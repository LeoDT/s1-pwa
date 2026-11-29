import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@/lib/api'
import { getHomeProxySettings } from '@/lib/contentProxy'
import { errorMessage } from '@/lib/errors'
import { startVerification, waitForVerification } from '@/lib/verification'

type State = 'idle' | 'starting' | 'waiting' | 'done' | 'error'

/**
 * 在家庭代理上打开一次滑块验证，并轮询验证结果。
 * 必须从点击事件同步调用 window.open，否则 iOS 会按弹窗拦截处理。
 */
export function VerificationButton({
  onVerified,
  label = '去验证',
}: {
  onVerified?: () => void
  label?: string
}) {
  const [state, setState] = useState<State>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const mounted = useRef(true)
  const controller = useRef<AbortController | null>(null)
  const popup = useRef<Window | null>(null)

  useEffect(() => () => {
    mounted.current = false
    controller.current?.abort()
  }, [])

  const cancel = () => {
    controller.current?.abort()
    popup.current?.close()
    popup.current = null
    setState('idle')
    setMessage(null)
  }

  const run = async () => {
    const settings = getHomeProxySettings()
    if (!settings.address || settings.cloudflareOnly) {
      setState('error')
      setMessage('S1 要求人机验证，请先配置并启用家庭代理。')
      return
    }

    const opened = window.open('', '_blank')
    popup.current = opened
    controller.current = new AbortController()
    setState('starting')
    setMessage(null)

    try {
      const url = await startVerification()
      if (!opened) {
        setState('error')
        setMessage('浏览器拦截了验证窗口，请允许弹窗后重试。')
        return
      }
      opened.location.replace(url)
      setState('waiting')

      const result = await waitForVerification(undefined, undefined, controller.current.signal)
      if (!mounted.current || result.error === 'verification_cancelled') return

      if (result.verified) {
        setState('done')
        setMessage('验证完成')
        onVerified?.()
        return
      }

      setState('error')
      const code = result.error ?? 'verification_timeout'
      setMessage(
        code === 'verification_timeout'
          ? '等待验证超时，请重试。'
          : errorMessage(new ApiError(code, '验证未完成', 502)),
      )
    } catch (error) {
      opened?.close()
      if (!mounted.current) return
      setState('error')
      setMessage(errorMessage(error))
    } finally {
      popup.current = null
    }
  }

  const busy = state === 'starting' || state === 'waiting'

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void run()}
          disabled={busy || state === 'done'}
          className="rounded-md border border-line px-3 py-1.5 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light disabled:opacity-50"
        >
          {state === 'starting'
            ? '正在打开…'
            : state === 'waiting'
              ? '等待验证…'
              : state === 'done'
                ? '已验证'
                : label}
        </button>
        {state === 'waiting' ? (
          <button
            type="button"
            onClick={cancel}
            className="rounded-md px-2 py-1.5 text-meta text-muted hover:bg-panel-light active:bg-panel-light"
          >
            取消
          </button>
        ) : null}
      </div>
      {message ? (
        <p
          role="status"
          className={state === 'error' ? 'text-meta text-danger' : 'text-meta text-muted'}
        >
          {message}
        </p>
      ) : null}
    </div>
  )
}
