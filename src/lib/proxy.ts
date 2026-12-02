/**
 * S1 直连传输层（油猴版）：
 * - iOS Safari（自带手机 UA）：同源 fetch，零额外权限弹窗、自动带 cookie 与重定向。
 * - 桌面 Firefox/Chrome（Tampermonkey）：GM.xmlHttpRequest 覆盖手机 UA，拿到手机版 HTML
 *   且复用浏览器原生登录态与 WAF clearance。
 * - 统一识别阿里云 ESA 人机验证拦截，避免将其当成正常页面交给解析器。
 */
import { ApiError } from './api'
import { gmRequest, hasGmXhr, parseRawHeader } from './gm'
import { isWafChallengeHtml, isWafHeader, WAF_VERIFICATION_REQUIRED } from './waf'
import { clearWafReloadGuard, tryAutoReloadForWaf } from '@/userscript/host'

export const UPSTREAM_ORIGIN = 'https://stage1st.com'
export const UPSTREAM_ROOT = `${UPSTREAM_ORIGIN}/2b/`

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
const ACCEPT_LANGUAGE = 'zh-CN,zh;q=0.9'
const GM_TIMEOUT_MS = 20_000

export interface ProxyResult {
  /** 最终落地的上游地址 */
  url: string
  status: number
  html: string
}

export function upstreamUrl(
  path: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const url = new URL(path, UPSTREAM_ROOT)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  return url.toString()
}

export function isMobileUa(ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /iPhone|iPad|iPod|Android|Mobile/i.test(ua)
}

function shouldUseGmMobileTransport(): boolean {
  return !isMobileUa() && hasGmXhr()
}

export interface ProxyFetchOptions {
  /** 命中 WAF 时是否自动刷新页面进入人机验证；后台静默探测可设为 false */
  autoReloadOnWaf?: boolean
}

function wafError(): ApiError {
  return new ApiError(WAF_VERIFICATION_REQUIRED, 'S1 要求人机验证，请前往原页面完成验证后返回', 502)
}

async function handleWafChallenge(autoReloadOnWaf: boolean): Promise<never> {
  if (autoReloadOnWaf) await tryAutoReloadForWaf()
  throw wafError()
}

async function fetchTextDirect(
  targetUrl: string,
  accept: string,
  options: ProxyFetchOptions = {},
): Promise<ProxyResult> {
  const autoReloadOnWaf = options.autoReloadOnWaf ?? true

  if (shouldUseGmMobileTransport()) {
    const response = await gmRequest({
      method: 'GET',
      url: targetUrl,
      timeout: GM_TIMEOUT_MS,
      headers: {
        'User-Agent': MOBILE_UA,
        Accept: accept,
        'Accept-Language': ACCEPT_LANGUAGE,
      },
    })
    const html = response.responseText ?? ''
    const tengine = parseRawHeader(response.responseHeaders, 'x-tengine-error')
    if (isWafHeader(tengine) || isWafChallengeHtml(html)) {
      await handleWafChallenge(autoReloadOnWaf)
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ApiError(`http_${response.status}`, `上游返回 ${response.status}`, response.status)
    }
    clearWafReloadGuard()
    return {
      url: response.finalUrl || targetUrl,
      status: response.status,
      html,
    }
  }

  const response = await fetch(targetUrl, { credentials: 'same-origin', redirect: 'follow' })
  if (isWafHeader(response.headers.get('x-tengine-error'))) {
    await response.body?.cancel().catch(() => undefined)
    await handleWafChallenge(autoReloadOnWaf)
  }
  const html = await response.text()
  if (isWafChallengeHtml(html)) {
    await handleWafChallenge(autoReloadOnWaf)
  }
  if (!response.ok) {
    throw new ApiError(`http_${response.status}`, `上游返回 ${response.status}`, response.status)
  }
  clearWafReloadGuard()
  return {
    url: response.url || targetUrl,
    status: response.status,
    html,
  }
}

export async function proxyFetch(targetUrl: string, options?: ProxyFetchOptions): Promise<ProxyResult> {
  return fetchTextDirect(targetUrl, HTML_ACCEPT, options)
}

export async function proxyJson<T>(targetUrl: string, options?: ProxyFetchOptions): Promise<T> {
  const result = await fetchTextDirect(targetUrl, 'application/json, text/plain, */*', options)
  try {
    return JSON.parse(result.html) as T
  } catch {
    throw new ApiError('bad_response', '上游返回了非 JSON 内容', result.status)
  }
}
