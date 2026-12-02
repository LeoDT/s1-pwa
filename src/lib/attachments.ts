/**
 * 附件下载：同源 fetch 取回 blob 再触发浏览器下载，自动携带浏览器登录态。
 */
import { ApiError } from './api'
import { isWafHeader, WAF_VERIFICATION_REQUIRED } from './waf'
import { clearWafReloadGuard, tryAutoReloadForWaf } from '@/userscript/host'

export async function downloadAttachment(url: string, fallbackName: string): Promise<void> {
  const response = await fetch(url, { credentials: 'same-origin', redirect: 'follow' })

  if (isWafHeader(response.headers.get('x-tengine-error'))) {
    await response.body?.cancel().catch(() => undefined)
    await tryAutoReloadForWaf()
    throw new ApiError(WAF_VERIFICATION_REQUIRED, 'S1 要求人机验证，请前往原页面完成验证后返回', 502)
  }

  if (!response.ok) {
    throw new ApiError(`http_${response.status}`, `附件下载失败（${response.status}）`, response.status)
  }

  clearWafReloadGuard()
  const blob = await response.blob()
  const filename = filenameFromDisposition(response.headers.get('content-disposition')) ?? fallbackName
  saveBlob(blob, filename)
}

/** 解析 RFC 5987 / 普通 filename=；解析不了返回 null，由调用方用帖子里的附件名兜底 */
export function filenameFromDisposition(value: string | null): string | null {
  if (!value) return null

  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(value)?.[1]
  if (encoded) {
    try {
      return decodeURIComponent(encoded)
    } catch {
      // 落到普通 filename
    }
  }

  const plain = /filename="?([^";]+)"?/i.exec(value)?.[1]
  return plain ? plain.trim() : null
}

function saveBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}
