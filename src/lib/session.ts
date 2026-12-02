import type { Session } from '@shared/types'
import { idbDel, idbGet, idbTransact } from './db'
import { parseUid } from './parser/dom'
import { invalidateProgressOperations, notifyProgress } from './progressEvents'
import { proxyFetch, upstreamUrl } from './proxy'

const SESSION_KEY = 'session'

export async function getSession(): Promise<Session | null> {
  return (await idbGet<Session>('kv', SESSION_KEY)) ?? null
}

export async function saveSession(session: Session): Promise<void> {
  let reset = false
  await idbTransact(['kv', 'progress', 'outbox'], 'readwrite', (tx) => {
    const kv = tx.objectStore('kv')
    const current = kv.get(SESSION_KEY)
    const owner = kv.get('readingOwner')
    let ready = 0
    const commit = () => {
      if (++ready !== 2) return
      const previousUid = (current.result as Session | undefined)?.uid ?? (owner.result as number | undefined)
      if (previousUid !== undefined && previousUid !== session.uid) {
        invalidateProgressOperations()
        tx.objectStore('progress').clear()
        tx.objectStore('outbox').clear()
        reset = true
      }
      kv.put(session, SESSION_KEY)
      kv.put(session.uid, 'readingOwner')
    }
    current.onsuccess = commit
    owner.onsuccess = commit
  })
  if (reset) notifyProgress()
}

export async function clearSession(): Promise<void> {
  invalidateProgressOperations()
  await idbDel('kv', SESSION_KEY)
}

/**
 * 通过轻量页面请求判断当前 S1 登录态：
 * uid≠0 → 已登录；uid=0 → 未登录（清掉本地会话）；请求失败 → 回退到本地缓存。
 */
export async function detectSession(): Promise<Session | null> {
  try {
    // 后台登录态探测命中 WAF 时静默回退缓存，不打断纯本地页面（如浏览历史）
    const result = await proxyFetch(upstreamUrl('forum.php', { mobile: 2 }), { autoReloadOnWaf: false })
    const uid = parseUid(result.html)
    if (uid === 0) {
      await clearSession()
      return null
    }
    const session: Session = { uid }
    await saveSession(session)
    return session
  } catch {
    return getSession()
  }
}
