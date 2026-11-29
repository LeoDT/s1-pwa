// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { handleHomeProxy, type ProxyConfig } from '../server/node/app'
import { WafSession } from '../server/node/waf'
import { MOBILE_UA } from '../server/core/upstream'

const config: ProxyConfig = {
  accessToken: 'secret',
  allowedOrigin: 'https://pwa.example',
  host: '127.0.0.1',
  port: 8788,
}

const CHALLENGE_HTML =
  '<html><textarea id="renderData">var requestInfo = {}</textarea><script>aliyunCaptcha</script></html>'

function challengeResponse() {
  const headers = new Headers({
    'content-type': 'text/html',
    'x-tengine-error': 'denied by http_security_level',
  })
  headers.append('set-cookie', 'acw_tc=tracking; Path=/; Max-Age=3600')
  headers.append('set-cookie', 'cdn_sec_tc=tracking2; Path=/; Max-Age=3600')
  return new Response(CHALLENGE_HTML, { headers })
}

function normalResponse(cookie = 'acw_sc__v2=clearance; Path=/; Max-Age=3600') {
  const headers = new Headers({ 'content-type': 'text/html' })
  headers.append('set-cookie', cookie)
  return new Response('<html>forum</html>', { headers })
}

function verifyUrl(nonce: string, params = ''): URL {
  return new URL(`http://home/verify?v=${nonce}${params}`)
}

function authorized(path: string, init: RequestInit = {}) {
  return new Request(`http://home${path}`, {
    ...init,
    headers: {
      origin: 'https://pwa.example',
      'x-app-token': 'secret',
      ...(init.headers as Record<string, string> | undefined),
    },
  })
}

describe('家庭代理人机验证', () => {
  it('从验证页到 clearance 的完整流程，握手用弹窗 UA、内容请求固定手机 UA', async () => {
    const responses = [
      challengeResponse(),
      normalResponse(),
      normalResponse(),
      normalResponse(),
    ]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)

    const { nonce } = waf.startVerification({ userAgent: 'iPhone-UA', acceptLanguage: 'zh-CN,zh' })
    const challenge = await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}`),
      verifyUrl(nonce),
    )
    expect(await challenge.text()).toContain('aliyunCaptcha')

    const firstHeaders = new Headers(fetch.mock.calls[0]?.[1]?.headers)
    expect(firstHeaders.get('user-agent')).toBe('iPhone-UA')
    expect(firstHeaders.get('accept-language')).toBe('zh-CN,zh')

    const submitted = await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )
    expect(await submitted.text()).toContain('验证完成')

    const submittedTarget = new URL(String(fetch.mock.calls[1]?.[0]))
    expect(submittedTarget.searchParams.get('u_atoken')).toBe('token')
    expect(submittedTarget.searchParams.get('u_asig')).toBe('sig')
    const submittedHeaders = new Headers(fetch.mock.calls[1]?.[1]?.headers)
    expect(submittedHeaders.get('cookie')).toContain('acw_tc=tracking')
    expect(submittedHeaders.get('cookie')).toContain('cdn_sec_tc=tracking2')
    expect(submittedHeaders.get('user-agent')).toBe('iPhone-UA')

    // 自检：先用验证 UA 确认 clearance 可用，再用手机 UA 确认内容请求不会被拦。
    const browserProbe = new Headers(fetch.mock.calls[2]?.[1]?.headers)
    expect(browserProbe.get('user-agent')).toBe('iPhone-UA')
    const mobileProbe = new Headers(fetch.mock.calls[3]?.[1]?.headers)
    expect(mobileProbe.get('user-agent')).toBe(MOBILE_UA)
    expect(mobileProbe.has('sec-ch-ua')).toBe(false)

    expect(waf.status()).toMatchObject({ verified: true })
    expect(waf.cookieHeader()).toContain('acw_sc__v2=clearance')
    expect(waf.profile()).toEqual({ userAgent: MOBILE_UA, acceptLanguage: 'zh-CN,zh;q=0.9' })
  })

  it('手机 UA 被 WAF 拒绝时回退验证 UA，之后不再重复试探', async () => {
    const rejected = new Response('', {
      headers: { 'x-tengine-error': 'denied by http_security_level' },
    })
    const responses = [
      challengeResponse(),
      normalResponse(),
      normalResponse(),
      rejected,
      challengeResponse(),
      normalResponse(),
      normalResponse(),
    ]
    const fetch = vi.fn(async () => responses.shift() ?? normalResponse())
    const waf = new WafSession(fetch, config.allowedOrigin)

    const { nonce } = waf.startVerification({ userAgent: 'desktop-ua' })
    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    const submitted = await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )

    expect(await submitted.text()).toContain('验证完成')
    expect(waf.status().verified).toBe(true)
    expect(waf.profile()?.userAgent).toBe('desktop-ua')
    expect(fetch).toHaveBeenCalledTimes(4)

    // 第二轮验证：已知手机 UA 会被拦，只做一次自检。
    const second = waf.startVerification({ userAgent: 'desktop-ua' })
    await waf.handleVerify(new Request(`http://home/verify?v=${second.nonce}`), verifyUrl(second.nonce))
    await waf.handleVerify(
      new Request(`http://home/verify?v=${second.nonce}&u_atoken=t&u_asig=s`),
      verifyUrl(second.nonce, '&u_atoken=t&u_asig=s'),
    )
    expect(fetch).toHaveBeenCalledTimes(7)
    expect(waf.profile()?.userAgent).toBe('desktop-ua')
  })

  it('验证页直接返回真实页面时不再要求滑块', async () => {
    const responses = [normalResponse(), normalResponse(), normalResponse()]
    const fetch = vi.fn(async () => responses.shift() ?? normalResponse())
    const waf = new WafSession(fetch, config.allowedOrigin)

    const { nonce } = waf.startVerification({ userAgent: 'iPhone-UA' })
    const page = await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))

    expect(await page.text()).toContain('验证完成')
    expect(waf.status()).toMatchObject({ verified: true })
    expect(waf.cookieHeader()).toContain('acw_sc__v2=clearance')
    expect(waf.profile()?.userAgent).toBe(MOBILE_UA)
  })

  it('用弹窗浏览器的 UA/语言/client hints 覆盖 PWA 上报值', async () => {
    const responses = [challengeResponse(), normalResponse(), new Response('<html>forum</html>')]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'pwa-ua', acceptLanguage: 'zh-CN' })

    await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}`, {
        headers: {
          'user-agent': 'safari-ua',
          'accept-language': 'en-US',
          'sec-ch-ua': '"Chromium";v="131"',
          'sec-ch-ua-platform': '"iOS"',
        },
      }),
      verifyUrl(nonce),
    )

    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers)
    expect(headers.get('user-agent')).toBe('safari-ua')
    expect(headers.get('accept-language')).toBe('en-US')
    expect(headers.get('sec-ch-ua')).toBe('"Chromium";v="131"')
    expect(headers.get('sec-ch-ua-platform')).toBe('"iOS"')
    expect(headers.get('referer')).toBe('https://stage1st.com/2b/')
  })

  it('把验证页 JS 写入本代理域名的 WAF cookie 一起提交', async () => {
    const responses = [challengeResponse(), normalResponse(), new Response('<html>forum</html>')]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'UA' })

    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`, {
        headers: { cookie: 'acw_sc__v2=from-browser; unrelated=1' },
      }),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )

    const headers = new Headers(fetch.mock.calls[1]?.[1]?.headers)
    expect(headers.get('cookie')).toContain('acw_sc__v2=from-browser')
    expect(headers.get('cookie')).not.toContain('unrelated')
    // 提交时带上浏览器的 acw_sc__v2；S1 响应里的同名 clearance 仍以服务端为准。
    expect(waf.cookieHeader()).toContain('acw_sc__v2=')
  })

  it('验证页注入的脚本通过 __bc 把 document.cookie 带回服务端', async () => {
    const responses = [challengeResponse(), normalResponse(), new Response('<html>forum</html>')]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'UA' })

    const challenge = await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}`),
      verifyUrl(nonce),
    )
    expect(await challenge.text()).toContain('__s1CookieCapture')

    const encoded = Buffer.from('acw_sc__v2=from-js; _c_test=fingerprint').toString('base64')
    await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig&__bc=${encodeURIComponent(encoded)}`),
      verifyUrl(nonce, `&u_atoken=token&u_asig=sig&__bc=${encodeURIComponent(encoded)}`),
    )

    const headers = new Headers(fetch.mock.calls[1]?.[1]?.headers)
    expect(headers.get('cookie')).toContain('acw_sc__v2=from-js')
    expect(headers.get('cookie')).toContain('_c_test=fingerprint')
  })

  it('POST 表单提交保留 body，并补上浏览器导航头', async () => {
    const responses = [challengeResponse(), normalResponse(), new Response('<html>forum</html>')]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'UA' })

    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'a=b&c=d',
      }),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )

    const init = fetch.mock.calls[1]?.[1]
    expect(init).toMatchObject({ method: 'POST', body: 'a=b&c=d' })
    const headers = new Headers(init?.headers)
    expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(headers.get('origin')).toBe('https://stage1st.com')
    expect(headers.get('referer')).toBe('https://stage1st.com/2b/forum.php?mobile=2')
  })

  it('clearance 存在时只追加 WAF cookie，不把登录 cookie 存进服务端', async () => {
    const responses = [challengeResponse(), normalResponse(), new Response('<html>forum</html>')]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'UA' })

    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )

    const headers = new Headers()
    headers.append('set-cookie', 'acw_new=refreshed')
    headers.append('set-cookie', 'B7Y9_auth=login')
    waf.capture(headers)

    expect(waf.cookieHeader()).toContain('acw_new=refreshed')
    expect(waf.cookieHeader()).not.toContain('B7Y9_auth')
  })

  it('token 成功后 302 仍带 x-tengine-error 时跟随跳转并接受 acw_sc__v3', async () => {
    const redirectHeaders = new Headers({
      'content-type': 'text/html',
      'x-tengine-error': 'denied by http_security_level',
      location: '/2b/forum.php?mobile=2',
    })
    redirectHeaders.append('set-cookie', 'acw_sc__v3=clear; Path=/; Max-Age=3600')
    redirectHeaders.append('set-cookie', 'B7Y9_2f85_sid=guest; Path=/')

    const responses = [
      challengeResponse(),
      new Response('', { status: 302, headers: redirectHeaders }),
      new Response('<html>forum</html>', { headers: { 'content-type': 'text/html' } }),
      new Response('<html>forum</html>', { headers: { 'content-type': 'text/html' } }),
    ]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'UA' })

    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    const submitted = await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )

    expect(await submitted.text()).toContain('验证完成')
    expect(waf.status().verified).toBe(true)
    expect(waf.cookieHeader()).toContain('acw_sc__v3=clear')
    expect(waf.cookieHeader()).not.toContain('B7Y9_2f85_sid')
    // challenge + submit + follow redirect + browser probe + mobile probe
    expect(fetch).toHaveBeenCalledTimes(5)
    const follow = fetch.mock.calls[2]
    expect(follow?.[1]).toMatchObject({ method: 'GET' })
    expect(String(follow?.[0])).toBe('https://stage1st.com/2b/forum.php?mobile=2')
  })

  it('重新验证期间状态保持未验证，但旧 clearance 仍可继续浏览', async () => {
    const responses = [challengeResponse(), normalResponse(), new Response('<html>forum</html>')]
    const fetch = vi.fn(async () => responses.shift() ?? new Response('<html>forum</html>'))
    const waf = new WafSession(fetch, config.allowedOrigin)

    const first = waf.startVerification({ userAgent: 'UA' })
    await waf.handleVerify(new Request(`http://home/verify?v=${first.nonce}`), verifyUrl(first.nonce))
    await waf.handleVerify(
      new Request(`http://home/verify?v=${first.nonce}&u_atoken=token&u_asig=sig`),
      verifyUrl(first.nonce, '&u_atoken=token&u_asig=sig'),
    )
    expect(waf.status().verified).toBe(true)
    const previous = waf.cookieHeader()
    expect(previous).toBeTruthy()

    waf.startVerification({ userAgent: 'UA2' })
    expect(waf.status().verified).toBe(false)
    expect(waf.cookieHeader()).toBe(previous)
  })

  it('验证后自检仍被拦截时报告 fingerprint 错误并作废 clearance', async () => {
    const responses = [challengeResponse(), normalResponse(), challengeResponse()]
    const fetch = vi.fn(async () => responses.shift() ?? challengeResponse())
    const waf = new WafSession(fetch, config.allowedOrigin)
    const { nonce } = waf.startVerification({ userAgent: 'UA' })

    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    const submitted = await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=token&u_asig=sig`),
      verifyUrl(nonce, '&u_atoken=token&u_asig=sig'),
    )
    expect(await submitted.text()).toContain('仍被拦截')

    expect(waf.status()).toMatchObject({
      verified: false,
      error: 'verification_fingerprint_mismatch',
    })
    expect(waf.cookieHeader()).toBeNull()
  })

  it('验证后的内容请求用手机 UA，而不是验证时的桌面 UA', async () => {
    const verification = [challengeResponse(), normalResponse(), normalResponse(), normalResponse()]
    const waf = new WafSession(vi.fn(async () => verification.shift() ?? normalResponse()), config.allowedOrigin)

    const { nonce } = waf.startVerification({ userAgent: 'desktop-ua' })
    await waf.handleVerify(new Request(`http://home/verify?v=${nonce}`), verifyUrl(nonce))
    await waf.handleVerify(
      new Request(`http://home/verify?v=${nonce}&u_atoken=t&u_asig=s`),
      verifyUrl(nonce, '&u_atoken=t&u_asig=s'),
    )
    expect(waf.profile()?.userAgent).toBe(MOBILE_UA)

    const upstream = vi.fn(
      async () =>
        new Response('<html class="pg_forumdisplay">mobile</html>', {
          headers: { 'content-type': 'text/html' },
        }),
    )
    const page = await handleHomeProxy(
      authorized(
        '/api/proxy?u=https%3A%2F%2Fstage1st.com%2F2b%2Fforum.php%3Fmod%3Dforumdisplay%26fid%3D4%26mobile%3D2',
      ),
      config,
      { waf, fetch: upstream as unknown as typeof fetch },
    )

    expect(await page.text()).toContain('pg_forumdisplay')
    const headers = new Headers(upstream.mock.calls[0]?.[1]?.headers)
    expect(headers.get('user-agent')).toBe(MOBILE_UA)
    expect(headers.get('cookie')).toContain('acw_sc__v2=clearance')
  })

  it('过期或未知 nonce 不会泄露状态', async () => {
    const waf = new WafSession(vi.fn(), config.allowedOrigin)
    const response = await waf.handleVerify(
      new Request('http://home/verify?v=nope'),
      verifyUrl('nope'),
    )
    expect(response.status).toBe(410)
    expect(await response.text()).toContain('已过期')
  })
})

describe('家庭代理验证路由', () => {
  it('start/status 需要访问令牌与允许来源，/verify 只认一次性 nonce', async () => {
    const fetch = vi.fn(async () => challengeResponse())
    const waf = new WafSession(fetch, config.allowedOrigin)

    const unauthorized = await handleHomeProxy(
      new Request('http://home/api/verify/start', { method: 'POST' }),
      config,
      { waf },
    )
    expect(unauthorized.status).toBe(401)

    const started = await handleHomeProxy(
      authorized('/api/verify/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userAgent: 'UA', acceptLanguage: 'zh-CN' }),
      }),
      config,
      { waf },
    )
    expect(started.status).toBe(200)
    expect(started.headers.get('access-control-allow-origin')).toBe(config.allowedOrigin)
    const { nonce } = (await started.json()) as { nonce: string }
    expect(nonce).toBeTruthy()

    const status = await handleHomeProxy(
      authorized('/api/verify/status'),
      config,
      { waf },
    )
    expect(await status.json()).toMatchObject({ ok: true, verified: false })

    // 顶层验证页不要求 Origin 或访问令牌，也不返回 CORS 头。
    const page = await handleHomeProxy(
      new Request(`http://home/verify?v=${nonce}`),
      config,
      { waf },
    )
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('aliyunCaptcha')
    expect(page.headers.has('access-control-allow-origin')).toBe(false)
    expect(page.headers.get('cache-control')).toBe('no-store')
  })

  it('没有 WafSession 时验证接口明确不可用', async () => {
    const start = await handleHomeProxy(
      authorized('/api/verify/start', { method: 'POST', body: '{}' }),
      config,
      {},
    )
    expect(start.status).toBe(503)
    const page = await handleHomeProxy(new Request('http://home/verify'), config, {})
    expect(page.status).toBe(503)
  })
})
