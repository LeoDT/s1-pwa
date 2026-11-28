import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProgressRow } from '@shared/types'
import { STORE_NAMES, idbClear, idbSet } from '@/lib/db'
import { flushProgress } from '@/lib/outbox'
import { recordReadingPosition, syncHistoryMirror } from '@/lib/progress'
import { isHistorySyncing, subscribeHistorySyncActivity } from '@/lib/progressEvents'
import { position } from './progress-fixtures'

const remote = vi.hoisted(() => ({ fetch: vi.fn(), index: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/historyApi', () => ({
  fetchHistory: remote.fetch,
  fetchHistoryIndex: remote.index,
  putServerProgress: remote.put,
}))

beforeEach(async () => {
  remote.fetch.mockReset().mockResolvedValue([])
  remote.index.mockReset().mockResolvedValue([])
  remote.put.mockReset().mockResolvedValue(undefined)
  await Promise.all(STORE_NAMES.map((store) => idbClear(store)))
  await idbSet('kv', 'session', { uid: 7 })
})

describe('history sync activity', () => {
  it('stays syncing for the whole mirror pull', async () => {
    const pull = Promise.withResolvers<ProgressRow[]>()
    remote.fetch.mockReturnValueOnce(pull.promise)
    const listener = vi.fn()
    const unsubscribe = subscribeHistorySyncActivity(listener)

    const inFlight = syncHistoryMirror()
    expect(isHistorySyncing()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)

    pull.resolve([])
    await inFlight
    expect(isHistorySyncing()).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('ignores an empty outbox but reports a real upload', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeHistorySyncActivity(listener)

    await flushProgress()
    expect(listener).not.toHaveBeenCalled()

    const observed: boolean[] = []
    remote.put.mockImplementation(async () => { observed.push(isHistorySyncing()) })
    await recordReadingPosition({ tid: 61 }, position(1, 'p', 3))
    await flushProgress()
    expect(observed).toEqual([true])
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })
})
