/**
 * 阿里云 ESA 的 WAF 验证。命中时上游返回 200 + 滑块页，
 * 不能当普通 HTML 透传给解析器。见 docs/home-proxy.md。
 */

export const WAF_VERIFICATION_REQUIRED = 'upstream_verification_required'
export const WAF_VERIFICATION_FAILED = 'verification_fingerprint_mismatch'

export interface UpstreamProfile {
  userAgent: string
  acceptLanguage: string
}

/** core 只依赖这个窄接口；具体状态由家庭代理的 Node 适配层持有。 */
export interface WafBridge {
  /** 服务端持有的 clearance，未验证时为 null */
  cookieHeader(): string | null
  /** 记录上游下发的 WAF cookie（只处理 WAF 名称） */
  capture(headers: Headers): void
  /** clearance 已失效 */
  invalidate(): void
  /** 验证时采集的客户端标识；未验证时为 null */
  profile(): UpstreamProfile | null
}

const WAF_COOKIE_PREFIXES = ['acw_', 'cdn_sec_']

export function isWafCookie(name: string): boolean {
  const lower = name.toLowerCase()
  return WAF_COOKIE_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

/** ESA 的 http_security_level 拦截同时用于普通请求和静态资源。 */
export function isWafChallenge(response: Response): boolean {
  const tengine = response.headers.get('x-tengine-error')?.toLowerCase() ?? ''
  return tengine.includes('http_security_level')
}

/** 兜底判断：验证页总是带 renderData + aliyunCaptcha。 */
export function isWafChallengeHtml(html: string): boolean {
  return html.includes('aliyunCaptcha') && (html.includes('renderData') || html.includes('requestInfo'))
}
