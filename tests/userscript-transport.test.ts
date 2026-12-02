import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch, getAppToken, setAppToken } from '@/lib/api'
import { proxyFetch } from '@/lib/proxy'
import { detectSession } from '@/lib/session'
import { WAF_VERIFICATION_REQUIRED } from '@/lib/waf'
import { setWorkerOrigin } from '@/lib/workerOrigin'
import * as host from '@/userscript/host'

const originalUa = navigator.userAgent

function setUa(ua: string) {
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true })
}

beforeEach(() => {
  localStorage.clear()
  delete globalThis.GM
  delete globalThis.GM_xmlhttpRequest
})

afterEach(() => {
  setUa(originalUa)
  delete globalThis.GM
  delete globalThis.GM_xmlhttpRequest
  vi.restoreAllMocks()
})

describe('userscript transport & Worker API client', () => {
  it('uses same-origin fetch on iOS Safari mobile UA even when GM.xmlHttpRequest exists', async () => {
    setUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile/15E148 Safari/604.1')
    const gmXhr = vi.fn()
    globalThis.GM = { xmlHttpRequest: gmXhr }
    const fetchSpy = vi.fn(async () => new Response('<body class="pg_index">ok</body>', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    const result = await proxyFetch('https://stage1st.com/2b/forum.php?mobile=2')
    expect(result.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(gmXhr).not.toHaveBeenCalled()
  })

  it('uses GM.xmlHttpRequest with mobile UA override on desktop browsers', async () => {
    setUa('Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    globalThis.GM = {
      xmlHttpRequest: vi.fn((details) => {
        expect(details.headers?.['User-Agent']).toContain('iPhone')
        details.onload?.({
          status: 200,
          finalUrl: 'https://stage1st.com/2b/forum.php?mobile=2',
          responseHeaders: 'content-type: text/html\r\n',
          responseText: '<body class="pg_index">mobile</body>',
        })
      }),
    }

    const result = await proxyFetch('https://stage1st.com/2b/forum.php?mobile=2')
    expect(result.html).toContain('mobile')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('detects Aliyun ESA WAF challenge in both header and HTML', async () => {
    setUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile/15E148 Safari/604.1')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('blocked', {
      status: 200,
      headers: { 'x-tengine-error': 'denied by http_security_level' },
    })))
    await expect(proxyFetch('https://stage1st.com/2b/forum.php?mobile=2')).rejects.toMatchObject({
      code: WAF_VERIFICATION_REQUIRED,
    })

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<script>aliyunCaptcha;renderData={}</script>', { status: 200 })))
    await expect(proxyFetch('https://stage1st.com/2b/forum.php?mobile=2')).rejects.toMatchObject({
      code: WAF_VERIFICATION_REQUIRED,
    })
  })

  it('stores sync token in GM storage when available and retries without keepalive on Firefox InvalidStateError', async () => {
    const store = new Map<string, unknown>()
    globalThis.GM = {
      getValue: async <T>(key: string, fallback?: T) => (store.has(key) ? (store.get(key) as T) : (fallback as T)),
      setValue: async (key: string, value: unknown) => { store.set(key, value) },
    }

    await setAppToken('my-sync-token')
    expect(await getAppToken()).toBe('my-sync-token')
    await setWorkerOrigin('https://worker.example')

    const fetchSpy = vi.fn()
      .mockRejectedValueOnce(new DOMException('An attempt was made to use an object that is not usable', 'InvalidStateError'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    const result = await apiFetch<{ ok: true }>('/api/history/42', {
      method: 'PUT',
      json: { hello: 1 },
      keepalive: true,
    })
    expect(result).toEqual({ ok: true })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy.mock.calls[0]![0]).toBe('https://worker.example/api/history/42')
    expect(fetchSpy.mock.calls[0]![1].headers).toEqual({
      'x-app-token': 'my-sync-token',
      'content-type': 'application/json; charset=utf-8',
    })
    expect(fetchSpy.mock.calls[0]![1].keepalive).toBe(true)
    expect(fetchSpy.mock.calls[1]![1].keepalive).toBeUndefined()
  })

  it('triggers auto WAF reload on user requests, clears guard on success, and keeps detectSession silent', async () => {
    setUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile/15E148 Safari/604.1')
    const reloadSpy = vi.spyOn(host, 'tryAutoReloadForWaf').mockResolvedValue(undefined)
    const clearSpy = vi.spyOn(host, 'clearWafReloadGuard')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('blocked', {
      status: 200,
      headers: { 'x-tengine-error': 'denied by http_security_level' },
    })))

    // 后台登录态探测命中 WAF 时不主动触发整页刷新
    expect(await detectSession()).toBeNull()
    expect(reloadSpy).not.toHaveBeenCalled()

    // 常规内容请求命中 WAF 时触发自动刷新
    await expect(proxyFetch('https://stage1st.com/2b/forum.php?mod=forumdisplay&fid=75&mobile=2')).rejects.toMatchObject({
      code: WAF_VERIFICATION_REQUIRED,
    })
    expect(reloadSpy).toHaveBeenCalledTimes(1)

    // 正常响应后清除熔断记录
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<body class="pg_forumdisplay">ok</body>', { status: 200 })))
    await proxyFetch('https://stage1st.com/2b/forum.php?mod=forumdisplay&fid=75&mobile=2')
    expect(clearSpy).toHaveBeenCalledTimes(1)
  })
})
