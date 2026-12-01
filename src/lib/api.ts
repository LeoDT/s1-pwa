import type { ApiErrorBody } from '@shared/types'
import { getAppToken } from './appToken'
import { getWorkerOrigin } from './workerOrigin'

export { getAppToken, setAppToken } from './appToken'

export class ApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

type JsonInit = Omit<RequestInit, 'body'> & { json?: unknown; body?: BodyInit }

export type { JsonInit }

async function resolveApiUrl(path: string): Promise<string> {
  if (/^https?:\/\//i.test(path)) return path
  const origin = await getWorkerOrigin()
  return origin ? `${origin}${path}` : path
}

async function fetchWithKeepaliveFallback(url: string, init: RequestInit): Promise<Response> {
  if (!init.keepalive) return fetch(url, init)
  try {
    return await fetch(url, init)
  } catch (error) {
    // Firefox 内容脚本沙箱里跨域 keepalive fetch 可能抛 InvalidStateError；
    // 退回普通 fetch，同时 outbox 保证离线/关闭标签后下次启动补传。
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    const { keepalive: _ignored, ...withoutKeepalive } = init
    return fetch(url, withoutKeepalive)
  }
}

function toPlainHeaders(raw: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!raw) return result
  if (Array.isArray(raw)) {
    for (const [key, value] of raw) result[key.toLowerCase()] = value
    return result
  }
  if (typeof (raw as Headers).forEach === 'function') {
    ;(raw as Headers).forEach((value, key) => {
      result[key.toLowerCase()] = value
    })
    return result
  }
  for (const [key, value] of Object.entries(raw)) {
    result[key.toLowerCase()] = value
  }
  return result
}

/** Worker JSON API 调用：自动解析 Worker 域名、带同步令牌、统一错误包装。 */
export async function apiFetch<T>(path: string, init: JsonInit = {}): Promise<T> {
  const { json: payload, headers: rawHeaders, ...rest } = init
  const headers = toPlainHeaders(rawHeaders)

  const token = await getAppToken()
  if (token) headers['x-app-token'] = token

  let body = rest.body
  if (payload !== undefined) {
    headers['content-type'] = 'application/json; charset=utf-8'
    body = JSON.stringify(payload)
  }

  const url = await resolveApiUrl(path)
  const response = await fetchWithKeepaliveFallback(url, { ...rest, headers, body })
  const text = await response.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      if (!response.ok) {
        throw new ApiError(`http_${response.status}`, `请求失败（${response.status}）`, response.status)
      }
      throw new ApiError('bad_response', '同步服务返回了无法识别的内容', response.status)
    }
  }

  if (!response.ok) {
    const error = parsed as Partial<ApiErrorBody> | null
    throw new ApiError(
      error?.code ?? `http_${response.status}`,
      error?.message ?? `请求失败（${response.status}）`,
      response.status,
    )
  }

  return parsed as T
}
