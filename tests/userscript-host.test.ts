import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter, parseSearchString, stringifySearchObject } from '@/app/router'
import {
  buildNativeS1Url,
  buildReaderEntryUrl,
  isReaderActivated,
  isWafPage,
  mountEntryLauncher,
  resolveInitialRoute,
  saveLastRoute,
  takeoverDocument,
} from '@/userscript/host'

beforeEach(() => {
  sessionStorage.clear()
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

afterEach(() => {
  sessionStorage.clear()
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
})
