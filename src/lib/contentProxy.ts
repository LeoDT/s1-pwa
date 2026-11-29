import { HOME_PROXY_PROTOCOL, HOME_PROXY_SERVICE } from '@shared/homeProxy'
import { ApiError } from './api'
import { getAppToken, subscribeAppToken } from './appToken'

export interface HomeProxySettings {
  address: string
  cloudflareOnly: boolean
}

export interface ContentProxyStatus {
  route: 'cloudflare' | 'home' | 'probing'
  available: boolean | null
  error: string | null
}

export interface ContentRouteContext {
  origin: string
  allowFallback: boolean
}

type ContentPath = '/api/proxy' | '/api/img' | '/api/file'
const STORAGE_KEY = 's1r:homeProxySettings'
/** 探针要装下 DNS、TLS、预检和一次 GET，家用链路上 1 秒必然误判。 */
const PROBE_TIMEOUT_MS = 3000
/** 必须长于家庭端 15 秒的上游超时，否则只是慢的页面会被误当成节点故障。 */
const CONTENT_TIMEOUT_MS = 20_000
const FILE_TIMEOUT_MS = 30_000
/** 家庭节点失败后的复核间隔；一次抖动只影响一两个请求。 */
const BACKOFF_MS = [2_000, 5_000, 15_000, 30_000]
const settingsListeners = new Set<() => void>()
const statusListeners = new Set<() => void>()
let settings = readSettings()
let status: ContentProxyStatus = { route: 'cloudflare', available: null, error: null }
let failures = 0
let retryAt = 0
let revision = 0
let probe: { controller: AbortController; promise: Promise<ContentProxyStatus> } | null = null

export function getHomeProxySettings(): HomeProxySettings {
  return settings
}

export function subscribeHomeProxySettings(listener: () => void): () => void {
  settingsListeners.add(listener)
  return () => settingsListeners.delete(listener)
}

export function normalizeHomeProxyAddress(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  let url: URL
  try { url = new URL(value) } catch { throw new Error('请输入完整的 HTTPS 地址') }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('家庭代理地址必须是 HTTPS 地址，不能包含路径、参数或账号密码')
  }
  return url.origin
}

export function saveHomeProxySettings(value: HomeProxySettings): void {
  const next = { address: normalizeHomeProxyAddress(value.address), cloudflareOnly: Boolean(value.cloudflareOnly) }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  settings = next
  resetRoute()
  for (const listener of settingsListeners) listener()
}

export function getContentProxyStatus(): ContentProxyStatus {
  return status
}

export function subscribeContentProxyStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

function publish(next: ContentProxyStatus): void {
  if (next.route === status.route && next.available === status.available && next.error === status.error) return
  status = next
  for (const listener of statusListeners) listener()
}

function resetRoute(): void {
  revision += 1
  probe?.controller.abort()
  probe = null
  failures = 0
  retryAt = 0
  publish({ route: 'cloudflare', available: null, error: null })
}

function markDown(error: string): void {
  failures += 1
  retryAt = Date.now() + BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1]!
  publish({ route: 'cloudflare', available: false, error })
}

subscribeAppToken(resetRoute)

export async function probeHomeProxy(): Promise<ContentProxyStatus> {
  if (!settings.address || settings.cloudflareOnly) return status
  if (probe) return probe.promise
  const currentRevision = revision
  const address = settings.address
  const controller = new AbortController()
  publish({ route: 'probing', available: null, error: null })
  const promise = (async () => {
    try {
      await withDeadline(controller, PROBE_TIMEOUT_MS, async () => {
        const token = await getAppToken()
        if (controller.signal.aborted) throw new Error('探测超时')
        const response = await fetch(`${address}/api/health`, {
          headers: token ? { 'x-app-token': token } : {},
          credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw new Error(`健康检查 HTTP ${response.status}`)
        const body = await response.json() as Record<string, unknown>
        if (body?.ok !== true || body.service !== HOME_PROXY_SERVICE || body.protocol !== HOME_PROXY_PROTOCOL) {
          throw new Error('家庭代理协议不匹配')
        }
      })
      if (revision === currentRevision) {
        failures = 0
        retryAt = 0
        publish({ route: 'home', available: true, error: null })
      }
    } catch (error) {
      if (revision === currentRevision) markDown(error instanceof Error ? error.message : '家庭代理不可用')
    } finally {
      if (revision === currentRevision) probe = null
    }
    return status
  })()
  probe = { controller, promise }
  return promise
}

export async function captureContentRoute(): Promise<ContentRouteContext> {
  if (!settings.address || settings.cloudflareOnly) return { origin: '', allowFallback: true }
  if (status.available !== true && Date.now() >= retryAt) await probeHomeProxy()
  return { origin: status.available === true ? settings.address : '', allowFallback: true }
}

function markHomeUnavailable(origin: string): void {
  if (origin !== settings.address || settings.cloudflareOnly) return
  revision += 1
  probe?.controller.abort()
  probe = null
  markDown('家庭代理请求失败，已回退 Cloudflare')
}

export async function routedContentFetch(
  path: ContentPath, query: string, init: RequestInit, route: ContentRouteContext,
): Promise<Response> {
  const endpoint = `${path}${query}`
  if (!route.origin) return fetch(endpoint, init)
  const origin = route.origin
  const method = init.method?.toUpperCase() ?? 'GET'
  let response: Response
  try {
    response = await withDeadline(new AbortController(), path === '/api/file' ? FILE_TIMEOUT_MS : CONTENT_TIMEOUT_MS, async (signal) => {
      const fetched = await fetch(`${origin}${endpoint}`, {
        ...init, credentials: 'omit', redirect: 'error', signal,
      })
      const body = fetched.body ? await fetched.arrayBuffer() : null
      return new Response(body, { status: fetched.status, statusText: fetched.statusText, headers: fetched.headers })
    })
  } catch (error) {
    markHomeUnavailable(origin)
    if (method !== 'GET' || !route.allowFallback) throw error
    route.origin = ''
    return fetch(endpoint, init)
  }
  // 家庭端自身的错误响应都带 x-s1-error（进程仍在，问题在上游）；没有该头的 5xx 才是节点故障。
  if (response.status >= 500 && !response.headers.has('x-s1-error')) {
    markHomeUnavailable(origin)
    if (method === 'GET' && route.allowFallback) {
      route.origin = ''
      return fetch(endpoint, init)
    }
  }
  return response
}

/** 家庭代理专用 API（验证等）。始终带访问令牌，不参与 Cloudflare 回退。 */
export async function fetchHomeProxy(
  path: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  if (!settings.address || settings.cloudflareOnly) {
    throw new ApiError('home_proxy_required', '请先配置并启用家庭代理', 503)
  }
  const token = await getAppToken()
  const headers = new Headers(init.headers)
  if (token) headers.set('x-app-token', token)

  return withDeadline(new AbortController(), timeoutMs, async (signal) => {
    const response = await fetch(`${settings.address}${path}`, {
      ...init,
      headers,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal,
    })
    const body = response.body ? await response.arrayBuffer() : null
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  })
}

export function startContentProxyLifecycle(): () => void {
  // 已确认可用时不做任何复核：内容请求本身就是健康信号，真失效会由请求降级。
  const recheck = () => {
    if (document.visibilityState === 'hidden' || probe || status.available === true) return
    retryAt = 0
    void probeHomeProxy()
  }
  window.addEventListener('online', recheck)
  window.addEventListener('focus', recheck)
  document.addEventListener('visibilitychange', recheck)
  void probeHomeProxy()
  return () => {
    window.removeEventListener('online', recheck)
    window.removeEventListener('focus', recheck)
    document.removeEventListener('visibilitychange', recheck)
  }
}

async function withDeadline<T>(controller: AbortController, ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('家庭代理请求超时')) }, ms)
  })
  try { return await Promise.race([run(controller.signal), timeout]) }
  finally { clearTimeout(timer) }
}

function readSettings(): HomeProxySettings {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<HomeProxySettings> | null
    if (typeof value?.address === 'string') {
      return { address: normalizeHomeProxyAddress(value.address), cloudflareOnly: Boolean(value.cloudflareOnly) }
    }
  } catch { /* 无效或不可用的存储按未配置处理。 */ }
  return { address: '', cloudflareOnly: false }
}
