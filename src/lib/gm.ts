/**
 * 油猴 GM API 薄封装：兼容 Tampermonkey（Firefox/Chrome）与 quoid/userscripts（iOS Safari），
 * 在单测或非油猴环境下降级为空实现，不抛 ReferenceError。
 */

export interface GmXhrRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD'
  url: string
  headers?: Record<string, string>
  data?: string
  timeout?: number
  responseType?: 'text' | 'blob' | 'arraybuffer' | 'json'
  onload?: (response: GmXhrResponse) => void
  onerror?: (error: { error?: string }) => void
  ontimeout?: () => void
}

export interface GmXhrResponse {
  status: number
  statusText?: string
  finalUrl?: string
  responseHeaders?: string
  responseText?: string
  response?: unknown
}

interface GmGlobal {
  getValue?: <T>(key: string, defaultValue?: T) => Promise<T>
  setValue?: <T>(key: string, value: T) => Promise<void>
  xmlHttpRequest?: (details: GmXhrRequest) => void
}

declare global {
  var GM: GmGlobal | undefined
  var GM_xmlhttpRequest: ((details: GmXhrRequest) => void) | undefined
}

export function hasGmStorage(): boolean {
  return (
    typeof globalThis.GM !== 'undefined' &&
    typeof globalThis.GM?.getValue === 'function' &&
    typeof globalThis.GM?.setValue === 'function'
  )
}

export async function gmGetValue<T>(key: string, fallback: T): Promise<T> {
  if (!hasGmStorage()) return fallback
  return (await globalThis.GM!.getValue!<T>(key, fallback)) ?? fallback
}

export async function gmSetValue<T>(key: string, value: T): Promise<void> {
  if (!hasGmStorage()) return
  await globalThis.GM!.setValue!(key, value)
}

function resolveGmXhr(): ((details: GmXhrRequest) => void) | null {
  if (typeof globalThis.GM !== 'undefined' && typeof globalThis.GM?.xmlHttpRequest === 'function') {
    return globalThis.GM.xmlHttpRequest.bind(globalThis.GM)
  }
  if (typeof globalThis.GM_xmlhttpRequest === 'function') {
    return globalThis.GM_xmlhttpRequest
  }
  return null
}

export function hasGmXhr(): boolean {
  return resolveGmXhr() !== null
}

export function gmRequest(
  details: Omit<GmXhrRequest, 'onload' | 'onerror' | 'ontimeout'>,
): Promise<GmXhrResponse> {
  const xhr = resolveGmXhr()
  if (!xhr) return Promise.reject(new Error('GM.xmlHttpRequest 不可用'))
  return new Promise<GmXhrResponse>((resolve, reject) => {
    xhr({
      ...details,
      onload: (response) => resolve(response),
      onerror: (err) => reject(new Error(err?.error || 'GM.xmlHttpRequest 网络错误')),
      ontimeout: () => reject(new Error('GM.xmlHttpRequest 请求超时')),
    })
  })
}

export function parseRawHeader(rawHeaders: string | undefined, name: string): string {
  if (!rawHeaders) return ''
  const target = name.toLowerCase()
  for (const line of rawHeaders.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx === -1) continue
    if (line.slice(0, idx).trim().toLowerCase() === target) {
      return line.slice(idx + 1).trim()
    }
  }
  return ''
}
