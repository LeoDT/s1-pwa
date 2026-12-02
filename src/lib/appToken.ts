import { idbDel, idbGet, idbSet } from './db'
import { gmGetValue, gmSetValue, hasGmStorage } from './gm'

const GM_KEY = 's1r_app_token'
const TOKEN_KEY = 'appToken'
const listeners = new Set<() => void>()

/** 同步令牌优先存 GM 存储（清站点数据不丢），非油猴环境回退到 IndexedDB。 */
export async function getAppToken(): Promise<string | null> {
  if (hasGmStorage()) {
    const value = await gmGetValue<string>(GM_KEY, '')
    return value ? value : null
  }
  return (await idbGet<string>('kv', TOKEN_KEY)) ?? null
}

export async function setAppToken(token: string | null): Promise<void> {
  const normalized = token?.trim() || null
  if (hasGmStorage()) {
    await gmSetValue(GM_KEY, normalized ?? '')
  } else if (normalized) {
    await idbSet('kv', TOKEN_KEY, normalized)
  } else {
    await idbDel('kv', TOKEN_KEY)
  }
  for (const listener of listeners) listener()
}

export function subscribeAppToken(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
