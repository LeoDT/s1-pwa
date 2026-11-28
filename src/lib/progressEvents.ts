export interface HistorySyncRequest {
  accountId: number
  pull?: boolean
  ifStale?: boolean
  keepalive?: boolean
}

const listeners = new Set<() => void>()
const syncListeners = new Set<(request: HistorySyncRequest) => void>()
const activityListeners = new Set<() => void>()
let generation = 0
let activeSyncs = 0

/** 标记一次历史同步开始/结束（上传 outbox 或拉取镜像），返回结束回调。 */
export function beginHistorySync(): () => void {
  if (activeSyncs++ === 0) notifyActivity()
  let ended = false
  return () => {
    if (ended) return
    ended = true
    if (--activeSyncs === 0) notifyActivity()
  }
}

export function isHistorySyncing(): boolean {
  return activeSyncs > 0
}

export function subscribeHistorySyncActivity(listener: () => void): () => void {
  activityListeners.add(listener)
  return () => { activityListeners.delete(listener) }
}

function notifyActivity(): void {
  for (const listener of activityListeners) listener()
}

export function requestHistorySync(request: HistorySyncRequest): void {
  for (const listener of syncListeners) listener(request)
}

export function subscribeHistorySync(listener: (request: HistorySyncRequest) => void): () => void {
  syncListeners.add(listener)
  return () => { syncListeners.delete(listener) }
}

export function subscribeProgress(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function notifyProgress(): void {
  for (const listener of listeners) listener()
}

export function progressGeneration(): number {
  return generation
}

export function invalidateProgressOperations(): void {
  generation += 1
}
