import { ApiError } from './api'

/**
 * 阿里云 ESA 人机验证识别：
 * 油猴直接运行在用户真实浏览器中，不再需要家庭代理桥接，
 * 但必须在入口与请求层识别滑块页，避免误清空滑块或报结构错误。
 */
export const WAF_VERIFICATION_REQUIRED = 'upstream_verification_required'

export function isWafHeader(value: string | null | undefined): boolean {
  return (value ?? '').toLowerCase().includes('http_security_level')
}

export function isWafChallengeHtml(html: string): boolean {
  return html.includes('aliyunCaptcha') && (html.includes('renderData') || html.includes('requestInfo'))
}

export function isVerificationRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === WAF_VERIFICATION_REQUIRED
}
