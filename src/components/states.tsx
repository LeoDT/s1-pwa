import type { ReactNode } from 'react'
import { AlertCircle, Inbox, ShieldAlert } from 'lucide-react'
import { isVerificationRequired } from '@/lib/waf'
import { exitToNativeS1, reloadForVerification } from '@/userscript/host'

export function ListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="divide-y divide-line">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex gap-3 px-4 py-3">
          <div className="size-10 shrink-0 animate-pulse rounded-sm bg-panel-light" />
          <div className="flex-1 space-y-2 py-1">
            <div className="h-3.5 w-4/5 animate-pulse rounded bg-panel-light" />
            <div className="h-3.5 w-3/5 animate-pulse rounded bg-panel-light" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function PostSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-4 p-4">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="space-y-2">
          <div className="h-3 w-1/3 animate-pulse rounded bg-panel-light" />
          <div className="h-4 w-full animate-pulse rounded bg-panel-light" />
          <div className="h-4 w-11/12 animate-pulse rounded bg-panel-light" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-panel-light" />
        </div>
      ))}
    </div>
  )
}

export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
      <Inbox size={22} className="text-muted" />
      <p className="text-body text-muted">{text}</p>
      {action}
    </div>
  )
}

export function ErrorState({
  message,
  onRetry,
  action,
  error,
}: {
  message: string
  onRetry?: () => void
  action?: ReactNode
  /** 传入原始错误时，人机验证类错误会显示去原页面验证入口 */
  error?: unknown
}) {
  const needsVerification = isVerificationRequired(error)

  return (
    <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
      {needsVerification ? (
        <ShieldAlert size={22} className="text-flag-strong" />
      ) : (
        <AlertCircle size={22} className="text-danger" />
      )}
      <p className="text-body text-danger">{message}</p>
      {needsVerification ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={reloadForVerification}
            className="rounded-md bg-accent-strong px-3.5 py-2 text-ui font-medium text-on-accent active:opacity-90"
          >
            刷新并完成人机验证
          </button>
          <button
            type="button"
            onClick={() => exitToNativeS1()}
            className="rounded-md border border-line px-3 py-2 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
          >
            返回 S1 原页面
          </button>
        </div>
      ) : onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md border border-line px-3 py-1.5 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
        >
          重试
        </button>
      ) : null}
      {action}
    </div>
  )
}
