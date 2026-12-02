import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter, parseSearchString, stringifySearchObject } from '@/app/router'
import {
  buildNativeS1Url,
  buildReaderEntryUrl,
  clearWafReloadGuard,
  isReaderActivated,
  isWafPage,
  markWafPageEncountered,
  mountEntryLauncher,
  requestAutoWafReload,
  resolveInitialRoute,
  saveLastRoute,
  takeoverDocument,
  tryAutoReloadForWaf,
} from '@/userscript/host'

beforeEach(() => {
  sessionStorage.clear()
  clearWafReloadGuard()
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

afterEach(() => {
  sessionStorage.clear()
  clearWafReloadGuard()
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('userscript host & light-DOM takeover', () => {
  it('recognizes ?s1r=1 and #s1r activation flags', () => {
    expect(isReaderActivated('https://stage1st.com/2b/?s1r=1')).toBe(true)
    expect(isReaderActivated('https://stage1st.com/2b/forum.php?mod=forumdisplay&fid=6&s1r=1')).toBe(true)
    expect(isReaderActivated('https://stage1st.com/2b/#s1r')).toBe(true)
    expect(isReaderActivated('https://stage1st.com/2b/forum.php')).toBe(false)
  })

  it('resolves initial route from S1 URL or falls back to sessionStorage', () => {
    saveLastRoute('/f/75')
    expect(resolveInitialRoute('https://stage1st.com/2b/?s1r=1')).toBe('/f/75')
    expect(resolveInitialRoute('https://stage1st.com/2b/thread-2294944-3-1.html?s1r=1')).toBe('/t/2294944/3')
    expect(resolveInitialRoute('https://stage1st.com/2b/forum.php?mod=forumdisplay&fid=6&s1r=1')).toBe('/f/6')

    sessionStorage.clear()
    expect(resolveInitialRoute('https://stage1st.com/2b/?s1r=1')).toBe('/')
  })

  it('builds entry and native exit URLs cleanly', () => {
    expect(buildReaderEntryUrl('https://stage1st.com/2b/thread-10-1-1.html')).toBe(
      'https://stage1st.com/2b/thread-10-1-1.html?s1r=1',
    )
    expect(buildNativeS1Url('https://stage1st.com/2b/thread-10-1-1.html?s1r=1')).toBe(
      'https://stage1st.com/2b/thread-10-1-1.html',
    )
    expect(buildNativeS1Url('https://stage1st.com/2b/#s1r')).toBe('https://stage1st.com/2b/')
  })

  it('detects Aliyun ESA WAF challenge page before takeover', () => {
    const doc = new DOMParser().parseFromString(
      '<html><body><script>window.renderData={};initAliyunCaptcha("aliyunCaptcha")</script></body></html>',
      'text/html',
    )
    expect(isWafPage(doc)).toBe(true)

    const normal = new DOMParser().parseFromString('<html lang="zh-CN"><body class="pg_index">S1</body></html>', 'text/html')
    expect(isWafPage(normal)).toBe(false)
  })

  it('strips S1 stylesheets, clears body, and mounts #root + inline CSS', () => {
    document.head.innerHTML = '<link rel="stylesheet" href="/s1.css"><style>body{color:red}</style>'
    document.body.innerHTML = '<div id="discuz-legacy">old</div>'

    const root = takeoverDocument('body { background: #f6f7eb; }')
    expect(root.id).toBe('root')
    expect(document.getElementById('discuz-legacy')).toBeNull()
    expect(document.head.querySelectorAll('link[rel="stylesheet"]').length).toBe(0)
    expect(document.head.querySelector('style[data-s1r-style]')?.textContent).toContain('#f6f7eb')
    expect(document.head.querySelector('meta[name="viewport"]')?.getAttribute('content')).toContain('viewport-fit=cover')
  })

  it('mounts a single entry launcher button on native S1 pages', () => {
    mountEntryLauncher()
    mountEntryLauncher()
    expect(document.querySelectorAll('#s1r-entry-launcher').length).toBe(1)
  })

  it('parses and navigates search strings without relying on URLSearchParams.entries()', async () => {
    const spy = vi.spyOn(URLSearchParams.prototype, 'entries').mockImplementation(() => ({}) as never)
    try {
      expect(parseSearchString('?a=1&b=hello+world&a=2')).toEqual({ a: ['1', '2'], b: 'hello world' })
      expect(stringifySearchObject({ a: ['1', '2'], b: 'hi' })).toBe('?a=1&a=2&b=hi')
      const router = createAppRouter('/f/6?s1r=1')
      await router.load()
      expect(router.state.location.pathname).toBe('/f/6')
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('auto-reloads on WAF only on activated stage1st host and deduplicates concurrent triggers', () => {
    const reload = vi.fn()
    const href = 'https://stage1st.com/2b/?s1r=1'

    expect(requestAutoWafReload({ hostname: 'localhost', href, reload })).toBe(false)
    expect(requestAutoWafReload({ hostname: 'stage1st.com', href: 'https://stage1st.com/2b/', reload })).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    expect(requestAutoWafReload({ hostname: 'stage1st.com', href, now: 1_000, reload })).toBe(true)
    expect(requestAutoWafReload({ hostname: 'stage1st.com', href, now: 1_010, reload })).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('stops auto-reload loop when previous reload did not land on a WAF page, and resets after WAF or success', async () => {
    const reload = vi.fn()
    const href = 'https://stage1st.com/2b/?s1r=1'

    // 第一次触发自动刷新
    await tryAutoReloadForWaf({ hostname: 'stage1st.com', href, now: 1_000, reload, fallbackDelayMs: 0 })
    expect(reload).toHaveBeenCalledTimes(1)

    // 模拟重载后未命中 WAF 页（sawWaf=false），冷却期内再次遇到 WAF 必须熔断
    expect(requestAutoWafReload({ hostname: 'stage1st.com', href, now: 5_000, reload })).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)

    // 若确实进入过 WAF 页，允许再试一次；连续达到上限后也会熔断
    markWafPageEncountered(6_000)
    await tryAutoReloadForWaf({ hostname: 'stage1st.com', href, now: 7_000, reload, fallbackDelayMs: 0 })
    expect(reload).toHaveBeenCalledTimes(2)
    markWafPageEncountered(8_000)
    expect(requestAutoWafReload({ hostname: 'stage1st.com', href, now: 9_000, reload })).toBe(false)

    // 任意上游请求成功清空熔断后，重新允许自动刷新
    clearWafReloadGuard()
    expect(requestAutoWafReload({ hostname: 'stage1st.com', href, now: 10_000, reload })).toBe(true)
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it('restores saved SPA route instead of entry URL right after a WAF reload', () => {
    const reload = vi.fn()
    saveLastRoute('/t/99999/4')
    requestAutoWafReload({
      hostname: 'stage1st.com',
      href: 'https://stage1st.com/2b/thread-2294944-3-1.html?s1r=1',
      now: 1_000,
      reload,
    })
    markWafPageEncountered(2_000)

    // 返回阅读器时优先恢复触发 WAF 前正在浏览的路由
    expect(resolveInitialRoute('https://stage1st.com/2b/thread-2294944-3-1.html?s1r=1', 5_000)).toBe('/t/99999/4')
    // 一次性标记消费后，普通访问仍优先解析入口 URL
    expect(resolveInitialRoute('https://stage1st.com/2b/thread-2294944-3-1.html?s1r=1', 6_000)).toBe('/t/2294944/3')
  })
})
