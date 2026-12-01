import { classifyLink } from '@/lib/links'
import { isWafChallengeHtml } from '@/lib/waf'

const ACTIVATION_PARAM = 's1r'
const ROUTE_STORAGE_KEY = 's1r:route'
const LAUNCHER_ID = 's1r-entry-launcher'

export function isReaderActivated(href = window.location.href): boolean {
  try {
    const url = new URL(href)
    if (url.searchParams.get(ACTIVATION_PARAM) === '1') return true
    return url.hash === '#s1r' || url.hash.startsWith('#s1r&')
  } catch {
    return false
  }
}

export function isWafPage(doc: Document = document): boolean {
  const bodyClass = doc.body?.className ?? ''
  if (/\bpg_(?:index|forumdisplay|viewthread|logging)\b/.test(bodyClass)) return false
  if (doc.querySelector('#wp, .forumlist, .threadlist, .viewthread, #loginform')) return false
  return isWafChallengeHtml(doc.documentElement?.outerHTML ?? '')
}

export function resolveInitialRoute(href = window.location.href): string {
  try {
    const target = classifyLink(href, href)
    if (target.kind === 'thread') {
      return target.page && target.page > 1 ? `/t/${target.tid}/${target.page}` : `/t/${target.tid}`
    }
    if (target.kind === 'forum') {
      return `/f/${target.fid}`
    }
  } catch {
    // fallback to sessionStorage
  }

  try {
    const saved = sessionStorage.getItem(ROUTE_STORAGE_KEY)
    if (saved && /^\/(?:f\/\d+|t\/\d+(?:\/\d+)?|history(?:\/t\/\d+(?:\/\d+)?)?)$/.test(saved)) {
      return saved
    }
  } catch {
    // ignore storage errors
  }

  return '/'
}

export function saveLastRoute(pathname: string): void {
  if (!/^\/(?:f\/\d+|t\/\d+(?:\/\d+)?|history(?:\/t\/\d+(?:\/\d+)?)?)$/.test(pathname)) return
  try {
    sessionStorage.setItem(ROUTE_STORAGE_KEY, pathname)
  } catch {
    // ignore storage errors
  }
}

export function buildReaderEntryUrl(href = window.location.href): string {
  const url = new URL(href)
  url.searchParams.set(ACTIVATION_PARAM, '1')
  return url.toString()
}

export function buildNativeS1Url(href = window.location.href): string {
  const url = new URL(href)
  url.searchParams.delete(ACTIVATION_PARAM)
  if (url.hash === '#s1r' || url.hash.startsWith('#s1r&')) url.hash = ''
  return url.toString()
}

export function exitToNativeS1(targetUrl?: string): void {
  window.location.href = targetUrl ?? buildNativeS1Url()
}

/** 刷新当前阅读器地址，让 S1 下发人机验证页；滑块完成后会自动回到同一地址并重进阅读器。 */
export function reloadForVerification(): void {
  window.location.reload()
}

/** 在原生 S1 页面右下角挂一个轻量入口按钮，方便随时进入阅读器（登录或过完滑块后一键返回）。 */
export function mountEntryLauncher(): void {
  if (document.getElementById(LAUNCHER_ID) || !document.body) return
  const button = document.createElement('button')
  button.id = LAUNCHER_ID
  button.type = 'button'
  button.textContent = 'S1 阅读器'
  Object.assign(button.style, {
    position: 'fixed',
    right: '14px',
    bottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
    zIndex: '2147483640',
    padding: '9px 14px',
    border: '1px solid #427b58',
    borderRadius: '999px',
    background: '#427b58',
    color: '#fbfcf2',
    fontSize: '13px',
    fontWeight: '600',
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
    boxShadow: '0 4px 14px rgba(0, 0, 0, 0.2)',
    cursor: 'pointer',
    WebkitTapHighlightColor: 'transparent',
  })
  button.addEventListener('click', () => {
    window.location.href = buildReaderEntryUrl()
  })
  document.body.appendChild(button)
}

/**
 * 轻 DOM 接管：移除 S1 原站样式表，统一 viewport，清空 body 并挂载 #root 与内联样式。
 * 相比 Shadow DOM，天然兼容 Tailwind v4 @property、:root/rem、dialog portal 与键盘快捷键。
 */
export function takeoverDocument(cssText: string): HTMLElement {
  for (const node of Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'))) {
    node.remove()
  }

  ensureMeta(
    'viewport',
    'width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover, interactive-widget=resizes-content',
  )
  ensureMeta('color-scheme', 'light')
  ensureMeta('theme-color', '#d0d7bb')

  document.title = 'S1 Reader'
  document.documentElement.removeAttribute('style')
  document.documentElement.className = ''
  document.body.removeAttribute('style')
  document.body.className = ''
  document.body.replaceChildren()

  const style = document.createElement('style')
  style.setAttribute('data-s1r-style', '1')
  style.textContent = cssText
  document.head.appendChild(style)

  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  return root
}

function ensureMeta(name: string, content: string): void {
  let meta = document.head.querySelector(`meta[name="${name}"]`)
  if (!meta) {
    meta = document.createElement('meta')
    meta.setAttribute('name', name)
    document.head.appendChild(meta)
  }
  meta.setAttribute('content', content)
}
