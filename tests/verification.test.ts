import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchHomeProxy: vi.fn(),
  getHomeProxySettings: vi.fn(),
}))

vi.mock('@/lib/contentProxy', () => ({
  fetchHomeProxy: mocks.fetchHomeProxy,
  getHomeProxySettings: mocks.getHomeProxySettings,
}))

let verification: typeof import('@/lib/verification')

beforeEach(async () => {
  vi.resetModules()
  mocks.fetchHomeProxy.mockReset()
  mocks.getHomeProxySettings.mockReset()
  verification = await import('@/lib/verification')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('开始人机验证', () => {
  it('未启用家庭代理时直接给出可操作错误', async () => {
    mocks.getHomeProxySettings.mockReturnValue({ address: '', cloudflareOnly: false })
    await expect(verification.startVerification()).rejects.toMatchObject({
      code: 'home_proxy_required',
    })
  })

  it('把浏览器 UA 与语言交给家庭代理，并返回一次性验证页地址', async () => {
    mocks.getHomeProxySettings.mockReturnValue({
      address: 'https://home.example',
      cloudflareOnly: false,
    })
    mocks.fetchHomeProxy.mockResolvedValue(Response.json({ ok: true, nonce: 'abc123', expiresAt: 1 }))

    await expect(verification.startVerification()).resolves.toBe(
      'https://home.example/verify?v=abc123',
    )
    const [path, init] = mocks.fetchHomeProxy.mock.calls[0]!
    expect(path).toBe('/api/verify/start')
    expect(init).toMatchObject({ method: 'POST' })
    const body = JSON.parse(String(init.body)) as Record<string, string>
    expect(body.userAgent).toBe(navigator.userAgent)
    expect(body.acceptLanguage).toBeTruthy()
  })

  it('家庭代理返回错误时保留 code/message', async () => {
    mocks.getHomeProxySettings.mockReturnValue({
      address: 'https://home.example',
      cloudflareOnly: false,
    })
    mocks.fetchHomeProxy.mockResolvedValue(
      Response.json({ ok: false, code: 'verification_unavailable', message: '未启用' }, { status: 503 }),
    )
    await expect(verification.startVerification()).rejects.toMatchObject({
      code: 'verification_unavailable',
      message: '未启用',
    })
  })
})

describe('等待验证结果', () => {
  it('状态变为已验证后返回', async () => {
    vi.useFakeTimers()
    mocks.fetchHomeProxy
      .mockResolvedValueOnce(Response.json({ ok: true, verified: false }))
      .mockResolvedValueOnce(Response.json({ ok: true, verified: true, verifiedAt: 123 }))

    const pending = verification.waitForVerification(10_000, 1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(pending).resolves.toMatchObject({ verified: true, verifiedAt: 123 })
  })

  it('代理返回 fingerprint 错误时立即停止轮询', async () => {
    mocks.fetchHomeProxy.mockResolvedValue(
      Response.json({ ok: true, verified: false, error: 'verification_fingerprint_mismatch' }),
    )
    await expect(verification.waitForVerification()).resolves.toMatchObject({
      verified: false,
      error: 'verification_fingerprint_mismatch',
    })
    expect(mocks.fetchHomeProxy).toHaveBeenCalledTimes(1)
  })

  it('超时返回可重试状态', async () => {
    vi.useFakeTimers()
    mocks.fetchHomeProxy.mockImplementation(() => Response.json({ ok: true, verified: false }))
    const pending = verification.waitForVerification(2_000, 1_000)
    await vi.advanceTimersByTimeAsync(2_100)
    await expect(pending).resolves.toMatchObject({ verified: false, error: 'verification_timeout' })
  })

  it('只有验证类错误触发验证按钮', async () => {
    // resetModules 后 verification 与静态导入的 ApiError 可能不是同一个类；
    // 从当前模块图重新取一次，模拟真实运行时的单例。
    const { ApiError: CurrentApiError } = await import('@/lib/api')
    expect(
      verification.isVerificationRequired(
        new CurrentApiError('upstream_verification_required', 'S1 要求人机验证', 502),
      ),
    ).toBe(true)
    expect(verification.isVerificationRequired(new CurrentApiError('upstream_error', 'x', 502))).toBe(false)
    expect(verification.isVerificationRequired(new Error('network'))).toBe(false)
  })
})
