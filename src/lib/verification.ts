import { ApiError } from './api'
import { fetchHomeProxy, getHomeProxySettings } from './contentProxy'

export const VERIFICATION_REQUIRED = 'upstream_verification_required'

export interface VerificationState {
  verified: boolean
  verifiedAt?: number
  error?: string
}

export function isVerificationRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === VERIFICATION_REQUIRED
}

interface StartResponse {
  ok?: boolean
  nonce?: string
  expiresAt?: number
  code?: string
  message?: string
}

/** 在家庭代理上创建一次性验证会话，返回滑块页地址。 */
export async function startVerification(): Promise<string> {
  const settings = getHomeProxySettings()
  if (!settings.address || settings.cloudflareOnly) {
    throw new ApiError('home_proxy_required', 'S1 要求人机验证，请先启用家庭代理', 503)
  }

  const response = await fetchHomeProxy('/api/verify/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      userAgent: navigator.userAgent,
      acceptLanguage: navigator.languages?.join(',') || navigator.language,
    }),
  })
  const payload = (await response.json().catch(() => null)) as StartResponse | null
  if (!response.ok || !payload?.nonce) {
    throw new ApiError(
      payload?.code ?? `http_${response.status}`,
      payload?.message ?? '无法开始验证',
      response.status,
    )
  }

  return `${settings.address}/verify?v=${encodeURIComponent(payload.nonce)}`
}

export async function getVerificationState(): Promise<VerificationState> {
  const response = await fetchHomeProxy('/api/verify/status', {}, 5_000)
  const payload = (await response.json().catch(() => null)) as
    | (VerificationState & { ok?: boolean; code?: string; message?: string })
    | null
  if (!response.ok || payload?.ok === false) {
    throw new ApiError(
      payload?.code ?? `http_${response.status}`,
      payload?.message ?? '无法读取验证状态',
      response.status,
    )
  }
  return {
    verified: payload?.verified === true,
    ...(payload?.verifiedAt !== undefined ? { verifiedAt: payload.verifiedAt } : {}),
    ...(payload?.error ? { error: payload.error } : {}),
  }
}

/**
 * 等待用户在弹窗里完成验证。弹窗被切到后台时定时器会暂停，
 * 回到前台后继续；超时交给调用方提示重试。
 */
export async function waitForVerification(
  timeoutMs = 10 * 60 * 1000,
  intervalMs = 2_000,
  signal?: AbortSignal,
): Promise<VerificationState> {
  const deadline = Date.now() + timeoutMs
  let failures = 0

  while (Date.now() < deadline) {
    if (signal?.aborted) return { verified: false, error: 'verification_cancelled' }

    try {
      const state = await getVerificationState()
      failures = 0
      if (state.verified || state.error) return state
    } catch (error) {
      failures += 1
      if (failures >= 3) throw error
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  return { verified: false, error: 'verification_timeout' }
}
