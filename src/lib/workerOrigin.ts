import { gmGetValue, gmSetValue, hasGmStorage } from './gm'

export const DEFAULT_WORKER_ORIGIN =
  (import.meta.env.VITE_WORKER_ORIGIN as string | undefined)?.trim().replace(/\/+$/, '') ||
  'https://s1-pwa.leodt2.workers.dev'

const GM_KEY = 's1r_worker_origin'
const STORAGE_KEY = 's1r:worker-origin'

const listeners = new Set<() => void>()

export function normalizeWorkerOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (trimmed === '') return ''
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('请输入有效的 HTTPS/HTTP 地址，例如 https://s1-pwa.leodt2.workers.dev')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('同步服务地址必须是 https:// 或 http://')
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('请只填写域名（Origin），不要包含路径或查询参数')
  }
  return url.origin
}

export async function getWorkerOrigin(): Promise<string> {
  if (hasGmStorage()) {
    const stored = await gmGetValue<string>(GM_KEY, '')
    return stored || DEFAULT_WORKER_ORIGIN
  }
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored !== null) return stored
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WORKER_ORIGIN
}

export async function setWorkerOrigin(raw: string): Promise<string> {
  const normalized = normalizeWorkerOrigin(raw)
  if (hasGmStorage()) {
    await gmSetValue(GM_KEY, normalized)
  } else {
    try {
      if (normalized) localStorage.setItem(STORAGE_KEY, normalized)
      else localStorage.removeItem(STORAGE_KEY)
    } catch {
      // ignore storage errors
    }
  }
  for (const listener of listeners) listener()
  return normalized || DEFAULT_WORKER_ORIGIN
}

export function subscribeWorkerOrigin(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
