// @vitest-environment node
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { deriveUserKey, IdentityError, requireIdentity } from '../server/core/identity'
import type { CoreDeps } from '../server/core/env'

const dummyStore = {} as CoreDeps['store']

describe('身份解析', () => {
  it('userKey = base64url(HMAC-SHA256(uid, secret))，与 Node 实现一致', async () => {
    const secret = 'test-secret'
    const expected = createHmac('sha256', secret)
      .update('12345')
      .digest('base64url')

    expect(await deriveUserKey(12345, secret)).toBe(expected)
    expect(await deriveUserKey(54321, secret)).not.toBe(expected)
  })

  it('从 x-s1-uid 解析合法正整数 uid 并派生 userKey，拒绝缺失/非法值与缺失密钥', async () => {
    const deps: CoreDeps = { env: { HISTORY_SECRET: 'test-secret' }, store: dummyStore }
    const ok = await requireIdentity(
      new Request('http://local.test/api/history', { headers: { 'x-s1-uid': '12345' } }),
      deps,
    )
    expect(ok).toEqual({
      uid: 12345,
      userKey: await deriveUserKey(12345, 'test-secret'),
    })

    for (const uid of ['0', '-1', 'abc', '1.5', '99999999999999999999', '']) {
      await expect(
        requireIdentity(new Request('http://local.test/api/history', { headers: { 'x-s1-uid': uid } }), deps),
      ).rejects.toMatchObject({ status: 401, code: 'auth_required' })
    }

    await expect(
      requireIdentity(new Request('http://local.test/api/history', { headers: { 'x-s1-uid': '12' } }), {
        env: {},
        store: dummyStore,
      }),
    ).rejects.toBeInstanceOf(IdentityError)
  })
})
