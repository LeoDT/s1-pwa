import { parseCookieHeader, parseSetCookies, type SerializableCookie } from '../core/cookies'
import { isUpstreamHost } from '../core/proxy'
import { ACCEPT_LANGUAGE, HTML_ACCEPT, MOBILE_UA } from '../core/upstream'
import {
  isWafChallenge,
  isWafChallengeHtml,
  isWafCookie,
  WAF_VERIFICATION_FAILED,
  type UpstreamProfile,
  type WafBridge,
} from '../core/waf'

const CHALLENGE_URL = 'https://stage1st.com/2b/forum.php?mobile=2'
/**
 * 内容请求固定使用的标识：S1 依据 UA 决定是否输出 mobile 模板，
 * `mobile=2` 参数压不过桌面 UA（会被 302 回 `mobile=no`）。
 */
const MOBILE_PROFILE: UpstreamProfile = {
  userAgent: MOBILE_UA,
  acceptLanguage: ACCEPT_LANGUAGE,
}

const SESSION_TTL_MS = 10 * 60 * 1000
const SESSION_LIMIT = 16
const HTML_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
}

interface Clearance {
  cookies: Map<string, SerializableCookie>
  /** 完成验证时的浏览器标识；WAF 若绑定 UA，只能继续用它 */
  verifyProfile: UpstreamProfile
  clientHeaders: Record<string, string>
  verifiedAt: number
}

type ProbeResult = 'ok' | 'challenge' | 'error'
type ContentProfile = 'mobile' | 'browser'

interface VerifySession {
  nonce: string
  createdAt: number
  profile: UpstreamProfile
  cookies: Map<string, SerializableCookie>
  /** 验证页 JS 设置在本代理域名下的 cookie（阿里云指纹 cookie） */
  browserCookies: Map<string, SerializableCookie>
  /** 浏览器导航会带的 client hints；服务端 fetch 默认没有 */
  clientHeaders: Record<string, string>
}

const CLIENT_HEADERS = ['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform']

export interface VerificationStatus {
  verified: boolean
  verifiedAt?: number
  error?: string
}

/**
 * 家庭代理的人机验证状态。clearance 只放进程内存：
 * 它是 IP 级凭证，不是 S1 登录凭证；重启后重新验证即可。
 */
export class WafSession implements WafBridge {
  private clearance: Clearance | null = null
  /** 内容请求实际使用的标识；验证完成后才确定 */
  private contentProfile: UpstreamProfile | null = null
  /** 已确认手机 UA 会被 WAF 拒绝，同一进程内不再重复试探 */
  private mobileUaRejected = false
  private failure: string | null = null
  private pendingSince: number | null = null
  private sessions = new Map<string, VerifySession>()

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly allowedOrigin: string = '',
  ) {}

  cookieHeader(): string | null {
    this.prune()
    return this.clearance ? cookiesToHeader(this.clearance.cookies) : null
  }

  capture(headers: Headers): void {
    const clearance = this.clearance
    if (!clearance) return
    const cookies = parseSetCookies(headers).filter(
      (cookie) => isWafCookie(cookie.name) || clearance.cookies.has(cookie.name),
    )
    if (cookies.length === 0) return
    for (const cookie of cookies) clearance.cookies.set(cookie.name, cookie)
    this.prune()
  }

  invalidate(): void {
    this.clearance = null
  }

  profile(): UpstreamProfile | null {
    return this.contentProfile
  }

  status(): VerificationStatus {
    this.prune()
    const verified =
      this.clearance !== null &&
      (this.pendingSince === null || this.clearance.verifiedAt > this.pendingSince)
    return verified && this.clearance
      ? { verified: true, verifiedAt: this.clearance.verifiedAt }
      : { verified: false, ...(this.failure ? { error: this.failure } : {}) }
  }

  startVerification(input?: { userAgent?: string; acceptLanguage?: string }): {
    nonce: string
    expiresAt: number
  } {
    this.failure = null
    this.pendingSince = Date.now()
    const profile: UpstreamProfile = {
      userAgent: cleanText(input?.userAgent, MOBILE_UA, 512),
      acceptLanguage: cleanText(input?.acceptLanguage, ACCEPT_LANGUAGE, 256),
    }
    const nonce = crypto.randomUUID().replace(/-/g, '')
    const createdAt = Date.now()
    this.sessions.set(nonce, {
      nonce,
      createdAt,
      profile,
      cookies: new Map(),
      browserCookies: new Map(),
      clientHeaders: {},
    })
    this.prune()
    return { nonce, expiresAt: createdAt + SESSION_TTL_MS }
  }

  async handleVerify(request: Request, url: URL): Promise<Response> {
    const nonce = url.searchParams.get('v') ?? ''
    const session = this.sessions.get(nonce)
    if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
      this.sessions.delete(nonce)
      return htmlPage('验证会话已过期', '请回到应用重新开始验证。', 410)
    }

    // 真正跑滑块的是弹窗里的浏览器；它的 UA/语言/客户端提示才是 S1 该看到的。
    const browserUserAgent = cleanText(request.headers.get('user-agent'), '', 512)
    const browserLanguage = cleanText(request.headers.get('accept-language'), '', 256)
    if (browserUserAgent) session.profile.userAgent = browserUserAgent
    if (browserLanguage) session.profile.acceptLanguage = browserLanguage
    for (const name of CLIENT_HEADERS) {
      const value = request.headers.get(name)
      if (value) session.clientHeaders[name] = value.slice(0, 512)
    }
    try {
      if (url.searchParams.has('u_atoken') || url.searchParams.has('u_asig')) {
        return await this.submit(session, request, url)
      }
      return await this.challenge(session)
    } catch (error) {
      console.log(
        JSON.stringify({
          event: 'waf_verify_error',
          reason: error instanceof Error ? error.name : 'unknown',
        }),
      )
      return htmlPage('验证暂时失败', 'S1 或验证服务不可达，请稍后重试。', 502)
    }
  }

  private async challenge(session: VerifySession): Promise<Response> {
    let current = new URL(CHALLENGE_URL)

    for (let hop = 0; hop <= 3; hop += 1) {
      const response = await this.fetchImpl(current.toString(), {
        headers: upstreamHeaders(
          session.profile,
          cookiesToHeader(session.cookies),
          session.clientHeaders,
          'https://stage1st.com/2b/',
        ),
        redirect: 'manual',
      })
      storeCookies(session.cookies, parseSetCookies(response.headers))

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => undefined)
        if (!location) return htmlPage('验证页异常', 'S1 验证页重定向缺少地址。', 502)
        const next = new URL(location, current)
        if (!isUpstreamHost(next.hostname)) {
          return htmlPage('验证页异常', 'S1 验证页重定向到了非 S1 地址。', 502)
        }
        current = next
        continue
      }

      const html = await response.text()
      if (isWafChallenge(response) || isWafChallengeHtml(html)) return htmlResponse(html)
      if (!response.ok) {
        return htmlPage('验证页异常', `S1 返回 ${response.status}，请稍后重试。`, 502)
      }
      // 页面能正常返回，说明这个验证会话已经拿到了 clearance，不需要再滑一次。
      const outcome = await this.finishVerification(session)
      if (outcome === 'invalid') {
        return htmlPage('验证页异常', 'S1 仍要求人机验证，请回到应用重新开始。', 502)
      }
      return this.successPage()
    }

    return htmlPage('验证页异常', 'S1 验证页重定向次数过多。', 502)
  }

  private async submit(session: VerifySession, request: Request, url: URL): Promise<Response> {
    const browserCookies = parseCookieHeader(request.headers.get('cookie'))
    const capturedCookies = parseCookieHeader(decodeCookieCapture(url.searchParams.get('__bc')))
    const addedCookies: string[] = []

    // __bc 是验证页的 document.cookie：阿里云 SDK 会写入 _c_* / _nb_* 指纹 cookie，
    // 这些不在 acw_* / cdn_sec_* 前缀里，但提交 token 时可能需要。
    for (const [name, value] of capturedCookies) {
      const cookie = { name, value }
      session.browserCookies.set(name, cookie)
      if (!session.cookies.has(name)) {
        session.cookies.set(name, cookie)
        addedCookies.push(name)
      }
    }
    // Cookie 头可能含 HttpOnly 的代理层 cookie；只补已知 WAF 名称作为兜底。
    for (const [name, value] of browserCookies) {
      if (isWafCookie(name) && !session.cookies.has(name)) {
        session.cookies.set(name, { name, value })
        addedCookies.push(name)
      }
    }

    const target = new URL(CHALLENGE_URL)
    for (const key of ['u_atoken', 'u_asig', 'u_aref']) {
      const value = url.searchParams.get(key)
      if (value) target.searchParams.set(key, value)
    }

    const body = request.method === 'POST' ? await request.text() : undefined
    const headers = upstreamHeaders(
      session.profile,
      cookiesToHeader(session.cookies),
      session.clientHeaders,
      CHALLENGE_URL,
    )
    if (body !== undefined) {
      headers.set(
        'content-type',
        request.headers.get('content-type') ?? 'application/x-www-form-urlencoded',
      )
      headers.set('origin', 'https://stage1st.com')
    }

    let currentUrl = new URL(target)
    let response = await this.fetchImpl(currentUrl.toString(), {
      method: request.method === 'POST' ? 'POST' : 'GET',
      headers,
      body,
      redirect: 'manual',
    })
    const submitStatus = response.status
    const submitLocation = response.headers.get('location')?.slice(0, 200) ?? ''
    const submitChallenge = isWafChallenge(response)
    const submitTengine = response.headers.get('x-tengine-error') ?? ''
    storeCookies(session.cookies, parseSetCookies(response.headers))

    // 浏览器会跟随 token 成功后的 302；逐跳带上新 cookie 才能拿到最终页面。
    // 302 上仍可能出现 x-tengine-error，不能只凭这个头提前失败。
    for (let hop = 0; hop < 4 && response.status >= 300 && response.status < 400; hop += 1) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) break
      const next = new URL(location, currentUrl)
      if (!isUpstreamHost(next.hostname)) break
      response = await this.fetchImpl(next.toString(), {
        method: 'GET',
        headers: upstreamHeaders(
          session.profile,
          cookiesToHeader(session.cookies),
          session.clientHeaders,
          currentUrl.toString(),
        ),
        redirect: 'manual',
      })
      currentUrl = next
      storeCookies(session.cookies, parseSetCookies(response.headers))
    }

    const html = await response.text()
    const token = url.searchParams.get('u_atoken')
    const sig = url.searchParams.get('u_asig')
    const challengeBody = isWafChallengeHtml(html)

    console.log(
      JSON.stringify({
        event: 'waf_verify_submit',
        status: submitStatus,
        location: submitLocation,
        finalStatus: response.status,
        challengeHeader: submitChallenge,
        finalChallengeHeader: isWafChallenge(response),
        challengeBody,
        hasToken: token !== null,
        hasSig: sig !== null,
        tokenLength: token?.length ?? 0,
        sigLength: sig?.length ?? 0,
        method: request.method,
        browserUserAgent: request.headers.get('user-agent')?.slice(0, 160) ?? '',
        challengeUserAgent: session.profile.userAgent.slice(0, 160),
        browserCookies: [...browserCookies.keys()].slice(0, 20),
        capturedCookies: [...capturedCookies.keys()].slice(0, 20),
        addedCookies: addedCookies.slice(0, 20),
        cookies: [...session.cookies.keys()].slice(0, 20),
        tengine: submitTengine,
        finalTengine: response.headers.get('x-tengine-error') ?? '',
      }),
    )

    if (challengeBody) {
      return htmlPage('验证未通过', 'S1 仍要求验证，请重新开始并完成滑块。', 403)
    }
    if (response.status >= 400) {
      return htmlPage('验证失败', `S1 返回 ${response.status}，请稍后重试。`, 502)
    }

    const outcome = await this.finishVerification(session)
    if (outcome === 'invalid') {
      return htmlPage(
        '验证已提交，但代理仍被拦截',
        'S1 可能绑定了浏览器指纹。请把这个提示反馈给开发者；当前只能先用浏览器直接访问。',
        502,
      )
    }
    return this.successPage()
  }

  /** 验证会话 → clearance，并选定内容请求的标识；失败时作废 clearance。 */
  private async finishVerification(session: VerifySession): Promise<ContentProfile | 'invalid'> {
    this.storeClearance(session)
    const outcome = await this.settleContentProfile()
    this.sessions.delete(session.nonce)
    if (outcome !== 'invalid') {
      console.log(
        JSON.stringify({ event: 'waf_profile_selected', selected: outcome, mobileUaRejected: this.mobileUaRejected }),
      )
      return outcome
    }

    const cookies = this.clearance ? [...this.clearance.cookies.keys()].filter(isWafCookie) : []
    this.invalidate()
    this.failure = WAF_VERIFICATION_FAILED
    console.log(JSON.stringify({ event: 'waf_verify_probe_failed', cookies }))
    return 'invalid'
  }

  /**
   * 验证成功后决定内容请求用哪个标识。滑块只能在弹窗浏览器里完成，
   * 而 S1 又按 UA 决定是否输出 mobile 模板，两者可能必须不同：
   * 先用验证时的 UA 确认 clearance 本身可用，再试手机 UA，被拦才退回验证 UA。
   */
  private async settleContentProfile(): Promise<ContentProfile | 'invalid'> {
    if ((await this.probe('browser')) === 'challenge') return 'invalid'

    if (!this.mobileUaRejected) {
      const mobile = await this.probe('mobile')
      if (mobile !== 'challenge') {
        this.contentProfile = MOBILE_PROFILE
        return 'mobile'
      }
      // 手机 UA 被 WAF 拒绝过一次就不再试，避免每次验证都多烧一个 clearance。
      this.mobileUaRejected = true
    }

    const clearance = this.clearance
    if (!clearance) return 'invalid'
    this.contentProfile = clearance.verifyProfile
    return 'browser'
  }

  /** 用指定标识请求一次 S1，判断该标识下的 clearance 是否仍然可用。 */
  private async probe(which: ContentProfile): Promise<ProbeResult> {
    const clearance = this.clearance
    if (!clearance) return 'challenge'
    const mobile = which === 'mobile'

    let result: ProbeResult
    try {
      const response = await this.fetchImpl(CHALLENGE_URL, {
        headers: upstreamHeaders(
          mobile ? MOBILE_PROFILE : clearance.verifyProfile,
          cookiesToHeader(clearance.cookies),
          // 手机探针必须和内容请求一样不带 client hints，否则不构成有效证据。
          mobile ? undefined : clearance.clientHeaders,
          CHALLENGE_URL,
        ),
        redirect: 'manual',
      })
      if (isWafChallenge(response)) {
        await response.body?.cancel().catch(() => undefined)
        result = 'challenge'
      } else {
        this.capture(response.headers)
        await response.body?.cancel().catch(() => undefined)
        result = 'ok'
      }
    } catch (error) {
      console.log(
        JSON.stringify({
          event: 'waf_verify_probe_error',
          reason: error instanceof Error ? error.name : 'unknown',
        }),
      )
      result = 'error'
    }

    console.log(JSON.stringify({ event: 'waf_profile_probe', profile: which, result }))
    return result
  }

  private storeClearance(session: VerifySession): void {
    const all = [...session.cookies]
    const wafCookies = all.filter(
      ([name]) => isWafCookie(name) || session.browserCookies.has(name),
    )
    // 阿里云目前用 acw_* / cdn_sec_* 以及 _c_* / _nb_* 指纹 cookie；若名称变化，
    // 先回退保存本次验证产生的 cookie，日志里的 fallback 标记便于后续收紧。
    const selected = wafCookies.length > 0 ? wafCookies : all
    this.clearance = {
      cookies: new Map(selected),
      verifyProfile: session.profile,
      clientHeaders: { ...session.clientHeaders },
      verifiedAt: Date.now(),
    }
    this.failure = null
    this.pendingSince = null
    console.log(
      JSON.stringify({
        event: 'waf_verified',
        cookies: selected.map(([name]) => name),
        fallback: wafCookies.length === 0,
      }),
    )
  }

  private successPage(): Response {
    const origin = JSON.stringify(this.allowedOrigin)
    return htmlPage(
      '验证完成',
      '可以关闭此页面，回到应用继续浏览。',
      200,
      `<script>
        try { if (window.opener) window.opener.postMessage({ type: 's1-verified' }, ${origin}); } catch (e) {}
        setTimeout(function () { try { window.close(); } catch (e) {} }, 900);
      </script>`,
    )
  }

  private prune(): void {
    const now = Date.now()

    if (this.clearance) {
      for (const [name, cookie] of this.clearance.cookies) {
        if (cookie.expires !== undefined && cookie.expires <= now) this.clearance.cookies.delete(name)
      }
      if (this.clearance.cookies.size === 0) this.clearance = null
    }

    for (const [nonce, session] of this.sessions) {
      if (now - session.createdAt > SESSION_TTL_MS) this.sessions.delete(nonce)
    }
    while (this.sessions.size > SESSION_LIMIT) {
      const oldest = this.sessions.keys().next()
      if (oldest.done) break
      this.sessions.delete(oldest.value)
    }
    if (this.pendingSince !== null && this.sessions.size === 0) this.pendingSince = null
  }
}

function upstreamHeaders(
  profile: UpstreamProfile,
  cookie: string | null,
  clientHeaders?: Record<string, string>,
  referer?: string,
): Headers {
  const headers = new Headers({
    'user-agent': profile.userAgent,
    'accept-language': profile.acceptLanguage,
    accept: HTML_ACCEPT,
    'accept-encoding': 'gzip, deflate, br',
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
    'sec-fetch-user': '?1',
    'upgrade-insecure-requests': '1',
  })
  if (referer) headers.set('referer', referer)
  if (cookie) headers.set('cookie', cookie)
  if (clientHeaders) {
    for (const [name, value] of Object.entries(clientHeaders)) headers.set(name, value)
  }
  return headers
}

function cookiesToHeader(cookies: Map<string, SerializableCookie>): string | null {
  if (cookies.size === 0) return null
  return [...cookies].map(([name, cookie]) => `${name}=${cookie.value}`).join('; ')
}

function storeCookies(
  target: Map<string, SerializableCookie>,
  cookies: SerializableCookie[],
): void {
  for (const cookie of cookies) target.set(cookie.name, cookie)
}

function cleanText(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return cleaned ? cleaned.slice(0, max) : fallback
}

const COOKIE_CAPTURE_SCRIPT = `<script id="__s1CookieCapture">
(function () {
  function capture() {
    try { return btoa(document.cookie || ''); } catch (e) { return ''; }
  }
  function wrap(name) {
    var original = window[name];
    if (typeof original !== 'function') return;
    window[name] = function (params) {
      try {
        params = params || {};
        var value = capture();
        if (value) params.__bc = value;
      } catch (e) {}
      return original.call(window, params);
    };
  }
  wrap('reGet');
  wrap('reform');
})();
</script>`

function htmlResponse(html: string): Response {
  const injected = html.includes('__s1CookieCapture')
    ? html
    : /<\/body>/i.test(html)
      ? html.replace(/<\/body>/i, `${COOKIE_CAPTURE_SCRIPT}</body>`)
      : `${html}${COOKIE_CAPTURE_SCRIPT}`
  return new Response(injected, { status: 200, headers: HTML_HEADERS })
}

function decodeCookieCapture(value: string | null): string | null {
  if (!value) return null
  try {
    return atob(value.replace(/ /g, '+'))
  } catch {
    return null
  }
}

function htmlPage(title: string, message: string, status = 200, extra = ''): Response {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body{margin:0;background:#f5f5f4;color:#292524;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  main{max-width:28rem;margin:15vh auto 0;padding:0 1.5rem}
  h1{font-size:1.25rem;margin:0 0 .5rem}
  p{margin:0;color:#57534e}
</style>
</head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main>${extra}</body>
</html>`
  return new Response(html, { status, headers: HTML_HEADERS })
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character,
  )
}
