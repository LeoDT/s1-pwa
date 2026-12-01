// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProgressIndexRow, ProgressRow } from '../shared/types'
import type { ProgressStore } from '../server/core/store'
import { handleApi } from '../server/core/index'

const SECRET = 'test-secret'
const COOKIE = 'B7Y9_2f85_auth=abc'
const idA = '00000000-0000-4000-8000-000000000001'
const idB = '00000000-0000-4000-8000-000000000002'
class MemoryStore implements ProgressStore {
  readonly rows = new Map<string, ProgressRow>()
  lastListArgs: { limit: number; offset: number } | null = null
  lastIndexLimit: number | null = null
  async upsert(userKey: string, incoming: ProgressRow): Promise<void> {
    const key = `${userKey}:${incoming.tid}`, old = this.rows.get(key)
    const newer = <T extends { at: number; id: string }>(a: T | null, b: T | null): T | null =>
      !a ? b : !b ? a : a.at !== b.at ? (a.at > b.at ? a : b) : (a.id >= b.id ? a : b)
    this.rows.set(key, { ...incoming, openedAt: Math.max(incoming.openedAt, old?.openedAt ?? 0),
      read: newer(incoming.read, old?.read ?? null), position: newer(incoming.position, old?.position ?? null) })
  }
  async list(user: string, limit: number, offset: number): Promise<ProgressRow[]> {
    this.lastListArgs = { limit, offset }
    return [...this.rows].filter(([key]) => key.startsWith(`${user}:`)).map(([, row]) => row).slice(offset, offset + limit)
  }
  async index(user: string, limit: number): Promise<ProgressIndexRow[]> {
    this.lastIndexLimit = limit
    return (await this.list(user, limit, 0)).map(({ tid, openedAt, read }) => ({ tid, openedAt, read }))
  }
  async remove(user: string, tid: number): Promise<void> { this.rows.delete(`${user}:${tid}`) }
  async clear(user: string): Promise<void> { for (const key of this.rows.keys()) if (key.startsWith(`${user}:`)) this.rows.delete(key) }
}
function boot() {
  const store = new MemoryStore()
  const api = (path: string, init: RequestInit & { uid?: string | null; cookie?: string | null } = {}) => {
    const { cookie = COOKIE, uid = null, ...rest } = init, headers = new Headers(rest.headers)
    if (cookie !== null) headers.set('x-s1-cookie', cookie)
    if (uid !== null) headers.set('x-s1-uid', uid)
    if (!headers.has('x-reading-schema')) headers.set('x-reading-schema', '2')
    return handleApi(new Request(`http://local.test${path}`, { ...rest, headers }), { env: { HISTORY_SECRET: SECRET }, store })
  }
  return { store, api }
}
function jsonInit(body: unknown): RequestInit { return { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } }
const validBody = { fid: 51, forumName: 'ＰＣ数码', title: '测试帖', metadataVersion: { at: 100, id: idA }, openedAt: 0,
  read: { at: 1792893264123, id: idA, replies: 580 }, position: { at: 1792893264123, id: idA, pid: 43400000, floor: 12, page: 1, totalPages: 15 } }
beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => new Response("<script>var discuz_uid = '77';</script>", { status: 200 }))))
afterEach(() => vi.unstubAllGlobals())

describe('history API', () => {
  it('requires schema 2 on every history endpoint', async () => {
    const { api } = boot()
    for (const [path, method] of [['/api/history', 'GET'], ['/api/history/index', 'GET'], ['/api/history/42', 'DELETE']]) {
      const response = await api(path, { method, headers: { 'x-reading-schema': '1' } })
      expect(response.status).toBe(409)
      expect((await response.json()).code).toBe('reading_schema_mismatch')
    }
  })
  it('PUT → GET → index → DELETE carries v2 rows and schemaVersion', async () => {
    const { api, store } = boot()
    const put = await api('/api/history/42', jsonInit(validBody))
    expect(put.status).toBe(200); expect(await put.json()).toMatchObject({ ok: true, schemaVersion: 2 })
    const list = await api('/api/history?limit=10&offset=0'), body = await list.json()
    expect(body).toMatchObject({ schemaVersion: 2, items: [{ tid: 42, read: validBody.read, position: validBody.position }] })
    expect(store.lastListArgs).toEqual({ limit: 10, offset: 0 })
    const index = await api('/api/history/index?limit=9999')
    expect(await index.json()).toMatchObject({ schemaVersion: 2, items: [{ tid: 42, openedAt: 0, read: validBody.read }] })
    expect(store.lastIndexLimit).toBe(2000)
    expect((await api('/api/history/42', { method: 'DELETE' })).status).toBe(200)
    expect(store.rows.size).toBe(0)
  })
  it('rejects legacy flat payload and validates nested counts/version ids', async () => {
    const { api, store } = boot()
    for (const body of [{ ...validBody, metadataVersion: undefined },
      { ...validBody, read: undefined, position: undefined, updatedAt: 4, replies: 4 },
      { ...validBody, read: { ...validBody.read, replies: -1 } },
      { ...validBody, position: { ...validBody.position, id: 'bad' } },
      { ...validBody, read: { ...validBody.read, at: 0 } }]) {
      expect((await api('/api/history/42', jsonInit(body))).status).toBe(400)
    }
    expect(store.rows.size).toBe(0)
  })
  it('accepts a claimed uid without touching the upstream', async () => {
    const { api, store } = boot()
    expect((await api('/api/history/42', { ...jsonInit(validBody), cookie: null, uid: '9' })).status).toBe(200)
    const list = await api('/api/history', { cookie: null, uid: '9' })
    expect(await list.json()).toMatchObject({ items: [{ tid: 42 }] })
    expect(fetch).not.toHaveBeenCalled()
    expect(store.rows.size).toBe(1)
  })
  it('prefers the claimed uid over the cookie probe partition', async () => {
    const { api } = boot()
    const cookie = 'unique-precedence-cookie'
    expect((await api('/api/history/42', { ...jsonInit(validBody), cookie, uid: '5' })).status).toBe(200)
    expect(await (await api('/api/history', { cookie, uid: '5' })).json()).toMatchObject({ items: [{ tid: 42 }] })
    expect(fetch).not.toHaveBeenCalled()
    expect(await (await api('/api/history', { cookie })).json()).toMatchObject({ items: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('rejects missing or malformed uid claims', async () => {
    const { api, store } = boot()
    for (const uid of ['0', '-1', 'abc', '1.5', '99999999999999999999', '']) {
      expect((await api('/api/history', { cookie: null, uid })).status).toBe(401)
    }
    expect((await api('/api/history', { cookie: null })).status).toBe(401)
    expect(store.rows.size).toBe(0)
  })
  it('retains authentication and route behavior', async () => {
    const { api } = boot()
    expect((await api('/api/history', { cookie: null })).status).toBe(401)
    expect((await api('/api/history/abc', jsonInit(validBody))).status).toBe(400)
    expect((await api('/api/history', { method: 'POST' })).status).toBe(405)
    expect((await api('/api/nope')).status).toBe(404)
  })
})

describe('history API CORS', () => {
  const S1_ORIGIN = 'https://stage1st.com'

  function call(path: string, init: RequestInit = {}, token = 'secret-token') {
    const store = new MemoryStore()
    return handleApi(new Request(`http://local.test${path}`, init), {
      env: { HISTORY_SECRET: SECRET, ACCESS_TOKEN: token },
      store,
    })
  }

  it('answers OPTIONS preflight for stage1st.com on history endpoints', async () => {
    const response = await call('/api/history/42', {
      method: 'OPTIONS',
      headers: {
        origin: S1_ORIGIN,
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'x-app-token, x-s1-uid, x-reading-schema, content-type',
      },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe(S1_ORIGIN)
    expect(response.headers.get('access-control-allow-methods')).toBe('PUT, DELETE, OPTIONS')
    expect(response.headers.get('access-control-allow-headers')).toContain('x-s1-uid')
    expect(response.headers.get('access-control-max-age')).toBe('86400')
    expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    expect(response.headers.get('vary')).toContain('Origin')
  })

  it('rejects preflight for unknown origins, disallowed headers, or unsupported methods', async () => {
    const badOrigin = await call('/api/history', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' },
    })
    expect(badOrigin.status).toBe(403)
    expect(badOrigin.headers.get('access-control-allow-origin')).toBeNull()

    const badHeader = await call('/api/history', {
      method: 'OPTIONS',
      headers: {
        origin: S1_ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'x-s1-cookie',
      },
    })
    expect(badHeader.status).toBe(403)

    const badMethod = await call('/api/history', {
      method: 'OPTIONS',
      headers: { origin: S1_ORIGIN, 'access-control-request-method': 'POST' },
    })
    expect(badMethod.status).toBe(403)
  })

  it('attaches CORS headers on allowed responses including 401 and keeps same-origin PWA working', async () => {
    const health = await call('/api/health', { headers: { origin: S1_ORIGIN } })
    expect(health.status).toBe(200)
    expect(health.headers.get('access-control-allow-origin')).toBe(S1_ORIGIN)
    expect(health.headers.get('vary')).toContain('Origin')

    const denied = await call('/api/history', { headers: { origin: S1_ORIGIN } })
    expect(denied.status).toBe(401)
    expect(denied.headers.get('access-control-allow-origin')).toBe(S1_ORIGIN)

    const pwaPut = await call('/api/history/42', {
      ...jsonInit(validBody),
      headers: {
        origin: 'https://s1-pwa.leodt2.workers.dev',
        'content-type': 'application/json',
        'x-app-token': 'secret-token',
        'x-s1-uid': '9',
        'x-reading-schema': '2',
      },
    })
    expect(pwaPut.status).toBe(200)
    expect(pwaPut.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('does not expose CORS on proxy endpoints', async () => {
    const preflight = await call('/api/proxy', {
      method: 'OPTIONS',
      headers: { origin: S1_ORIGIN, 'access-control-request-method': 'GET' },
    })
    expect(preflight.status).toBe(405)
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
  })
})
