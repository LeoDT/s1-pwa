import type { ApiErrorBody } from '../../shared/types'
import type { CoreEnv } from './env'

export const USERSCRIPT_ORIGIN = 'https://stage1st.com'

const CORS_ALLOWED_HEADERS = ['x-app-token', 'x-s1-uid', 'x-reading-schema', 'content-type'] as const
const CORS_EXPOSED_HEADERS = 'X-S1-Error'
const CORS_MAX_AGE = '86400'

export function appendVary(headers: Headers, value: string): void {
  const existing = headers.get('vary')
  if (!existing) {
    headers.set('vary', value)
    return
  }
  const items = new Set(existing.split(',').map((item) => item.trim().toLowerCase()))
  const additions = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item && !items.has(item.toLowerCase()))
  if (additions.length > 0) headers.set('vary', `${existing}, ${additions.join(', ')}`)
}

/** 仅向允许的跨站来源附加 CORS 响应头；同源 PWA 请求不受影响。 */
export function applyCors(response: Response, request: Request): Response {
  const origin = request.headers.get('origin')
  appendVary(response.headers, 'Origin')
  if (origin === USERSCRIPT_ORIGIN) {
    response.headers.set('access-control-allow-origin', origin)
    response.headers.set('access-control-expose-headers', CORS_EXPOSED_HEADERS)
  }
  return response
}

/** 处理油猴跨站请求的 CORS 预检；不放行未授权来源或未声明的方法/请求头。 */
export function handleCorsPreflight(request: Request, allowedMethods: readonly string[]): Response {
  const origin = request.headers.get('origin')
  const method = request.headers.get('access-control-request-method')?.trim().toUpperCase() ?? ''
  const requestedHeaders = (request.headers.get('access-control-request-headers') ?? '')
    .split(',')
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean)

  if (
    origin !== USERSCRIPT_ORIGIN ||
    !allowedMethods.includes(method) ||
    requestedHeaders.some((header) => !CORS_ALLOWED_HEADERS.includes(header as (typeof CORS_ALLOWED_HEADERS)[number]))
  ) {
    const response = fail(403, 'preflight_forbidden', '不允许该跨域请求')
    appendVary(response.headers, 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers')
    return response
  }

  const response = new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-methods': [...allowedMethods, 'OPTIONS'].join(', '),
      'access-control-allow-headers': CORS_ALLOWED_HEADERS.join(', '),
      'access-control-max-age': CORS_MAX_AGE,
    },
  })
  appendVary(response.headers, 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers')
  return applyCors(response, request)
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json; charset=utf-8')
  headers.set('cache-control', 'no-store')
  return new Response(JSON.stringify(data), { ...init, headers })
}

export function fail(status: number, code: string, message: string): Response {
  const body: ApiErrorBody = { ok: false, code, message }
  return json(body, { status, headers: { 'x-s1-error': code } })
}

/** 固定长度比较，避免逐字节提前返回。 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

/**
 * 访问令牌校验。未配置 ACCESS_TOKEN 时视为关闭鉴权。
 * 返回 null 表示通过。
 */
export function checkAppToken(request: Request, env: CoreEnv): Response | null {
  const expected = env.ACCESS_TOKEN
  if (!expected) return null

  const provided = request.headers.get('x-app-token')
  if (!provided) return fail(401, 'token_required', '需要访问令牌')
  if (!timingSafeEqual(provided, expected)) {
    return fail(401, 'token_invalid', '访问令牌无效')
  }
  return null
}
