import { base64UrlEncode } from './upstream'

export interface SerializableCookie {
  name: string
  value: string
  /** epoch ms；undefined 表示会话 cookie */
  expires?: number
}

/** 解析单条 Set-Cookie；只保留代理客户端需要的 name/value/expires。 */
export function parseSetCookie(header: string): SerializableCookie | null {
  const [pair, ...attributes] = header.split(';')
  const separator = pair?.indexOf('=') ?? -1
  if (!pair || separator <= 0) return null

  const name = pair.slice(0, separator).trim()
  const value = pair.slice(separator + 1).trim()
  if (!name) return null

  let expires: number | undefined
  for (const attribute of attributes) {
    const [key, rawValue] = attribute.split('=')
    const attributeName = key?.trim().toLowerCase()
    if (attributeName === 'max-age' && rawValue) {
      const seconds = Number.parseInt(rawValue.trim(), 10)
      if (Number.isFinite(seconds)) expires = Date.now() + seconds * 1000
    } else if (attributeName === 'expires' && rawValue && expires === undefined) {
      const parsed = Date.parse(rawValue.trim())
      if (Number.isFinite(parsed)) expires = parsed
    }
  }

  return expires === undefined ? { name, value } : { name, value, expires }
}

export function parseSetCookies(headers: Headers): SerializableCookie[] {
  const raw =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : ([] as string[]).concat(headers.get('set-cookie') ?? [])

  return raw.map(parseSetCookie).filter((cookie): cookie is SerializableCookie => cookie !== null)
}

/** 客户端 jar 与 `x-s1-set-cookie` 共用的线缆编码。 */
export function encodeSetCookies(cookies: SerializableCookie[]): string | null {
  if (cookies.length === 0) return null
  return base64UrlEncode(JSON.stringify(cookies))
}

export function serializeSetCookies(
  headers: Headers,
  filter?: (cookie: SerializableCookie) => boolean,
): string | null {
  const cookies = parseSetCookies(headers)
  return encodeSetCookies(filter ? cookies.filter(filter) : cookies)
}

export function parseCookieHeader(value: string | null | undefined): Map<string, string> {
  const cookies = new Map<string, string>()
  if (!value) return cookies
  for (const part of value.split(';')) {
    const pair = part.trim()
    if (!pair) continue
    const separator = pair.indexOf('=')
    if (separator <= 0) continue
    const name = pair.slice(0, separator).trim()
    if (!name) continue
    cookies.set(name, pair.slice(separator + 1).trim())
  }
  return cookies
}

/**
 * 合并多段 `name=value; ...`，后面的覆盖前面的。
 * 服务端 WAF clearance 用在后段，保证同名时优先于客户端 jar。
 */
export function mergeCookieHeaders(...values: (string | null | undefined)[]): string | null {
  const merged = new Map<string, string>()
  for (const value of values) {
    for (const [name, cookie] of parseCookieHeader(value)) merged.set(name, cookie)
  }
  if (merged.size === 0) return null
  return [...merged].map(([name, value]) => `${name}=${value}`).join('; ')
}
