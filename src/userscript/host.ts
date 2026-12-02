import { classifyLink } from '@/lib/links'
import { isWafChallengeHtml } from '@/lib/waf'

const ACTIVATION_PARAM = 's1r'
const ROUTE_STORAGE_KEY = 's1r:route'
const WAF_RELOAD_STORAGE_KEY = 's1r:waf-reload'
const WAF_RELOAD_COOLDOWN_MS = 20_000
const WAF_ROUTE_RESTORE_TTL_MS = 10 * 60 * 1000
const WAF_RELOAD_FALLBACK_MS = 2_500
const MAX_CONSECUTIVE_WAF_RELOADS = 2
const LAUNCHER_ID = 's1r-entry-launcher'

interface WafReloadState {
  at: number
  sawWaf: boolean
  restoreRoute: boolean
  attempts: number
}

export interface AutoWafReloadOptions {
  now?: number
  hostname?: string
  href?: string
  reload?: () => void
  fallbackDelayMs?: number
}

let autoReloadPending = false

export function isUpstreamHost(hostname = window.location.hostname): boolean {
  return hostname === 'stage1st.com' || hostname.endsWith('.stage1st.com')
}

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

function readSavedRoute(): string | null {
  try {
    const saved = sessionStorage.getItem(ROUTE_STORAGE_KEY)
    if (saved && /^\/(?:f\/\d+|t\/\d+(?:\/\d+)?|history(?:\/t\/\d+(?:\/\d+)?)?)$/.test(saved)) {
      return saved
    }
  } catch {
    // ignore storage errors
  }
  return null
}

function readWafReloadState(): WafReloadState | null {
  try {
    const raw = sessionStorage.getItem(WAF_RELOAD_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WafReloadState> | null
    if (!parsed || typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null
    return {
      at: parsed.at,
      sawWaf: Boolean(parsed.sawWaf),
      restoreRoute: Boolean(parsed.restoreRoute),
      attempts: typeof parsed.attempts === 'number' && parsed.attempts > 0 ? parsed.attempts : 1,
    }
  } catch {
    return null
  }
}

function writeWafReloadState(state: WafReloadState): void {
  try {
    sessionStorage.setItem(WAF_RELOAD_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // ignore storage errors
  }
}

/** 任意上游请求成功或测试复位时清除自动刷新熔断记录。 */
export function clearWafReloadGuard(): void {
  autoReloadPending = false
  try {
    sessionStorage.removeItem(WAF_RELOAD_STORAGE_KEY)
  } catch {
    // ignore storage errors
  }
}

/** 启动守卫确认当前页确为 WAF 滑块页时记录，表示刷新已生效而非无效循环。 */
export function markWafPageEncountered(now = Date.now()): void {
  const previous = readWafReloadState()
  if (!previous) return
  writeWafReloadState({
    ...previous,
    at: now,
    sawWaf: true,
    restoreRoute: true,
  })
}

export function resolveInitialRoute(href = window.location.href, now = Date.now()): string {
  const wafState = readWafReloadState()
  if (wafState?.restoreRoute) {
    // 消费掉一次性路由恢复标记，但保留冷却时间戳直到上游请求成功
    writeWafReloadState({ ...wafState, restoreRoute: false })
    if (now - wafState.at < WAF_ROUTE_RESTORE_TTL_MS) {
      const saved = readSavedRoute()
      if (saved) return saved
    }
  }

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

  return readSavedRoute() ?? '/'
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

function triggerPageReloadForWaf(href = window.location.href): void {
  try {
    const url = new URL(href)
    // 若仅通过 #s1r 激活，补上 ?s1r=1 避免 WAF 302 重定向丢失 hash
    if (url.searchParams.get(ACTIVATION_PARAM) !== '1') {
      window.location.href = buildReaderEntryUrl(href)
      return
    }
  } catch {
    // fallback to reload
  }
  window.location.reload()
}

/** 刷新当前阅读器地址，让 S1 下发人机验证页；滑块完成后会自动回到同一地址并恢复原路由。 */
export function reloadForVerification(): void {
  autoReloadPending = true
  writeWafReloadState({
    at: Date.now(),
    sawWaf: false,
    restoreRoute: true,
    attempts: 1,
  })
  triggerPageReloadForWaf()
}

/**
 * 命中 WAF 时尝试自动刷新当前页面进入人机验证：
 * - 仅在 stage1st.com 且阅读器已激活时生效；
 * - 并发命中只触发一次刷新；
 * - 冷却期内若上次刷新未进入 WAF 页（防缓存/UA 差异引发死循环），或连续两次仍未恢复，则停止自动刷新并返回 false。
 */
export function requestAutoWafReload(options: AutoWafReloadOptions = {}): boolean {
  const now = options.now ?? Date.now()
  const hostname = options.hostname ?? window.location.hostname
  const href = options.href ?? window.location.href
  if (!isUpstreamHost(hostname) || !isReaderActivated(href)) return false

  if (autoReloadPending) return true

  const previous = readWafReloadState()
  const withinCooldown = previous !== null && now - previous.at < WAF_RELOAD_COOLDOWN_MS
  if (withinCooldown && (!previous.sawWaf || previous.attempts >= MAX_CONSECUTIVE_WAF_RELOADS)) {
    return false
  }

  const attempts = withinCooldown ? previous.attempts + 1 : 1
  autoReloadPending = true
  writeWafReloadState({
    at: now,
    sawWaf: false,
    restoreRoute: true,
    attempts,
  })

  const reload = options.reload ?? (() => triggerPageReloadForWaf(href))
  try {
    reload()
  } catch {
    autoReloadPending = false
    return false
  }
  return true
}

/**
 * 自动刷新已触发时短暂等待浏览器卸载页面，避免跳转前顶部闪现红字报错；
 * 若刷新被浏览器阻止或取消，超时后恢复状态并返回，交由调用方抛出 WAF 错误兜底。
 */
export async function tryAutoReloadForWaf(options: AutoWafReloadOptions = {}): Promise<void> {
  if (!requestAutoWafReload(options)) return
  const delay = options.fallbackDelayMs ?? WAF_RELOAD_FALLBACK_MS
  await new Promise((resolve) => setTimeout(resolve, delay))
  autoReloadPending = false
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
