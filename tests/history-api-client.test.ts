import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { idbClear, idbSet } from '@/lib/db'
import { progressRow } from './progress-fixtures'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, apiFetch: mocks.apiFetch }
})

import { fetchHistory, putServerProgress } from '@/lib/historyApi'

beforeEach(async () => {
  await idbClear('kv')
  mocks.apiFetch.mockReset().mockResolvedValue({ schemaVersion: 2, items: [] })
})

describe('history API identity headers', () => {
  it('declares the local session uid and no longer forwards the S1 cookie', async () => {
    await idbSet('kv', 'session', { uid: 7 })
    await putServerProgress(progressRow(), true, 7)
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/history/50', expect.objectContaining({
      method: 'PUT', keepalive: true,
    }))
    const headers = mocks.apiFetch.mock.calls[0]![1].headers as Headers
    expect(headers.get('x-reading-schema')).toBe('2')
    expect(headers.get('x-s1-uid')).toBe('7')
    expect(headers.has('x-s1-cookie')).toBe(false)
  })

  it('rejects an upload whose account no longer matches the local session', async () => {
    await idbSet('kv', 'session', { uid: 8 })
    await expect(putServerProgress(progressRow(), false, 7)).rejects.toMatchObject({
      code: 'reading_account_changed', status: 409,
    })
    expect(mocks.apiFetch).not.toHaveBeenCalled()
  })

  it('fails locally without a session instead of calling the API', async () => {
    await expect(fetchHistory()).rejects.toMatchObject({ code: 'auth_required', status: 401 })
    expect(mocks.apiFetch).not.toHaveBeenCalled()
  })
})
