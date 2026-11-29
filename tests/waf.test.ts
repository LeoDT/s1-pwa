// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CoreDeps } from '../server/core/env'
import { mergeCookieHeaders, parseSetCookies } from '../server/core/cookies'
import { fetchUpstreamAsset } from '../server/core/fetchUpstream'
import { requireIdentity } from '../server/core/identity'
import { handleProxy } from '../server/core/proxy'
import {
  isWafChallenge,
  isWafChallengeHtml,
  isWafCookie,
  WAF_VERIFICATION_REQUIRED,
  type UpstreamProfile,
  type WafBridge,
} from '../server/core/waf'

const profile: UpstreamProfile = { userAgent: 'test-agent', acceptLanguage: 'zh-CN,zh;q=0.9' }

function wafBridge(overrides: Partial<WafBridge> = {}): WafBridge {
  return {
    cookieHeader: () => 'acw_sc__v2=clearance',
    capture: vi.fn(),
    invalidate: vi.fn(),
    profile: () => profile,
    ...overrides,
  }
}

function deps(supplied: Partial<CoreDeps> = {}): CoreDeps {
  return { env: {}, store: {} as CoreDeps['store'], ...supplied }
}

function target(path = '/2b/forum.php?mobile=2'): URL {
  return new URL(`https://stage1st.com${path}`)
}

function proxyRequest(cookie = 'sid=test') {
  return new Request(
    `http://home/api/proxy?u=${encodeURIComponent(target().toString())}`,
    { headers: { 'x-s1-cookie': cookie } },
  )
}

function decodeCookies(value: string): Array<{ name: string; value: string }> {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
}

afterEach(() => vi.restoreAllMocks())

describe('WAF 识别', () => {
  it('识别 ESA 的验证页与 WAF cookie', () => {
    expect(isWafChallenge(new Response('', { headers: { 'x-tengine-error': 'denied by http_security_level' } }))).toBe(true)
    expect(isWafChallenge(new Response('', { headers: { 'x-tengine-error': 'other' } }))).toBe(false)
    expect(isWafChallengeHtml('<textarea id="renderData">var requestInfo = {}</textarea><script src="aliyunCaptcha"></script>')).toBe(true)
    expect(isWafChallengeHtml('<html>forum</html>')).toBe(false)
    expect(isWafCookie('acw_sc__v2')).toBe(true)
    expect(isWafCookie('cdn_sec_tc')).toBe(true)
    expect(isWafCookie('B7Y9_auth')).toBe(false)
  })

  it('客户端 cookie 与服务端 clearance 合并，后者同名优先', () => {
    expect(mergeCookieHeaders('a=1; b=2', 'b=3; acw_sc__v2=x')).toBe('a=1; b=3; acw_sc__v2=x')
    expect(mergeCookieHeaders('a=1', null, '')).toBe('a=1')
    expect(mergeCookieHeaders('', null)).toBeNull()
  })
})

describe('handleProxy 遇到人机验证', () => {
  it('不把验证页交给解析器，返回明确错误并作废 clearance', async () => {
    const waf = wafBridge()
    const fetch = vi.fn(async () => new Response('<html>CAPTCHA</html>', {
      headers: {
        'content-type': 'text/html',
        'x-tengine-error': 'denied by http_security_level',
        'x-upstream-status': '200',
      },
    }))

    const request = proxyRequest()
    const response = await handleProxy(request, deps({ fetch, waf }), new URL(request.url))

    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ code: WAF_VERIFICATION_REQUIRED })
    expect(response.headers.get('x-s1-error')).toBe(WAF_VERIFICATION_REQUIRED)
    expect(waf.invalidate).toHaveBeenCalled()
    expect(waf.capture).not.toHaveBeenCalled()
  })

  it('注入服务端 clearance、使用验证时采集的 UA，并过滤 WAF Set-Cookie', async () => {
    const waf = wafBridge()
    const headers = new Headers({ 'content-type': 'text/html' })
    headers.append('set-cookie', 'B7Y9_auth=login; Path=/; Max-Age=60')
    headers.append('set-cookie', 'acw_tc=tracking; Path=/; Max-Age=3600')
    const fetch = vi.fn(async () => new Response('page', { headers }))

    const request = proxyRequest()
    const response = await handleProxy(request, deps({ fetch, waf }), new URL(request.url))

    const forwarded = new Headers(fetch.mock.calls[0]?.[1]?.headers)
    expect(forwarded.get('cookie')).toBe('sid=test; acw_sc__v2=clearance')
    expect(forwarded.get('user-agent')).toBe('test-agent')
    expect(forwarded.get('accept-language')).toBe('zh-CN,zh;q=0.9')
    expect(waf.capture).toHaveBeenCalledWith(expect.any(Headers))

    const encoded = response.headers.get('x-s1-set-cookie')
    expect(encoded).toBeTruthy()
    expect(decodeCookies(encoded!).map((cookie) => cookie.name)).toEqual(['B7Y9_auth'])
  })
})

describe('图片/附件与身份探针', () => {
  it('fetchUpstreamAsset 也识别验证页', async () => {
    const waf = wafBridge()
    const result = await fetchUpstreamAsset({
      target: new URL('https://stage1st.com/2b/a.png'),
      cookie: 'sid=test',
      waf,
      accept: 'image/*',
      maxBytes: 1024,
      label: '图片',
      fetch: vi.fn(async () => new Response('', {
        headers: { 'x-tengine-error': 'denied by http_security_level' },
      })),
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.response.status).toBe(502)
    expect(await result.response.json()).toMatchObject({ code: WAF_VERIFICATION_REQUIRED })
    expect(waf.invalidate).toHaveBeenCalled()
  })

  it('身份探针遇到验证页返回 502 而不是误判为未登录', async () => {
    const fetch = vi.fn(async () => new Response('', {
      headers: { 'x-tengine-error': 'denied by http_security_level' },
    }))
    const request = new Request('http://home/api/history', {
      headers: { 'x-s1-cookie': 'unique-cookie-for-waf-test' },
    })

    await expect(
      requireIdentity(request, deps({ env: { HISTORY_SECRET: 'secret' }, fetch })),
    ).rejects.toMatchObject({ code: WAF_VERIFICATION_REQUIRED, status: 502 })
  })

  it('parseSetCookies 兼容多条 Set-Cookie 与 Max-Age', () => {
    const headers = new Headers()
    headers.append('set-cookie', 'a=1; Path=/')
    headers.append('set-cookie', 'b=2; Max-Age=60')

    const cookies = parseSetCookies(headers)
    expect(cookies.map((cookie) => cookie.name)).toEqual(['a', 'b'])
    expect(cookies[0]?.expires).toBeUndefined()
    expect(cookies[1]?.expires).toBeGreaterThan(Date.now())
  })
})
