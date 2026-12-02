/**
 * 身份解析：uid → userKey。
 * 油猴端直接从页面 `discuz_uid` 声明 `x-s1-uid`，Worker 不再访问 S1 上游。
 */
import type { CoreDeps } from './env'

export interface Identity {
  uid: number
  /** HMAC-SHA256(uid, HISTORY_SECRET)，D1 分区键 */
  userKey: string
}

export class IdentityError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'IdentityError'
    this.status = status
    this.code = code
  }
}

export async function requireIdentity(request: Request, deps: CoreDeps): Promise<Identity> {
  const secret = deps.env.HISTORY_SECRET
  if (!secret) {
    throw new IdentityError(500, 'internal_error', '服务端未配置 HISTORY_SECRET')
  }

  const uid = claimedUid(request)
  if (uid === null) {
    throw new IdentityError(401, 'auth_required', '登录已过期，请重新登录')
  }

  return { uid, userKey: await deriveUserKey(uid, secret) }
}

/** 客户端声明的 uid 来自页面 `discuz_uid`；单用户部署下与访问令牌同级信任。 */
function claimedUid(request: Request): number | null {
  const raw = request.headers.get('x-s1-uid')?.trim()
  if (!raw || !/^\d+$/.test(raw)) return null
  const uid = Number(raw)
  return Number.isSafeInteger(uid) && uid > 0 ? uid : null
}

/** HMAC-SHA256(uid, secret) → base64url；uid 不可从结果反推 */
export async function deriveUserKey(uid: number, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(uid)))
  return base64UrlEncode(new Uint8Array(signature))
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
