import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, LogIn, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import pkg from '../../../package.json'
import { useSession } from '@/features/auth/useSession'
import { BoardsPanel } from '@/features/boards/BoardsPanel'
import { apiFetch, getAppToken, setAppToken } from '@/lib/api'
import { errorMessage } from '@/lib/errors'
import { clearImageDimensions } from '@/lib/imageDimensions'
import { savePrefs } from '@/lib/prefs'
import { requestHistorySync } from '@/lib/progressEvents'
import { upstreamUrl } from '@/lib/proxy'
import { useDeferredLoading } from '@/lib/useDeferredLoading'
import { usePrefs } from '@/lib/usePrefs'
import { cn } from '@/lib/utils'
import { DEFAULT_WORKER_ORIGIN, getWorkerOrigin, setWorkerOrigin } from '@/lib/workerOrigin'
import { exitToNativeS1 } from '@/userscript/host'

const LOGIN_URL = upstreamUrl('member.php', { mod: 'logging', action: 'login' })

export function SettingsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // 焦点落在弹层本身（tabIndex=-1），避免打开瞬间给「关闭」按钮画焦点环
      dialog.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      onClose={onClose}
      onCancel={onClose}
      aria-labelledby="settings-title"
      className="m-0 mt-auto w-full max-w-none bg-transparent p-0 backdrop:bg-black/45 focus:outline-none sm:m-auto sm:max-w-md"
    >
      <div className="flex max-h-[80dvh] flex-col overflow-hidden rounded-t-lg bg-canvas sm:rounded-lg">
        <div className="flex shrink-0 items-center justify-between border-b border-line bg-panel px-4 py-3">
          <h2 id="settings-title" className="text-title font-semibold text-heading">
            设置
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center rounded-md px-3 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
          >
            关闭
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <AccountSection />
          <SyncSection active={open} />
          <BoardsPanel active={open} />
          <ReadingSection />
          <HostSection />
          <StorageSection />
          <AboutSection />
        </div>
      </div>
    </dialog>
  )
}

function AccountSection() {
  const queryClient = useQueryClient()
  const session = useSession()
  const account = session.data
  const showSessionPending = useDeferredLoading(session.isPending)

  return (
    <section className="space-y-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h3 className="text-ui font-medium text-muted">S1 账号</h3>
        <button
          type="button"
          onClick={() => void queryClient.invalidateQueries({ queryKey: ['session'] })}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-meta text-muted transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
        >
          <RefreshCw size={14} />
          重新检测
        </button>
      </div>

      {showSessionPending ? <p className="text-ui text-muted">正在检查登录状态…</p> : null}

      {account ? (
        <>
          <div className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-ui">
            <ShieldCheck size={18} className="text-accent-strong" />
            <span className="text-text">已登录（uid {account.uid}）</span>
          </div>
          <p className="text-meta leading-relaxed text-muted">
            复用当前浏览器的 S1 登录态；如需切换账号或发帖，可先返回 S1 原页面操作。
          </p>
        </>
      ) : (
        <>
          <p className="text-ui leading-relaxed text-muted">
            未登录：帖子照常看，但不记录或同步阅读历史。
          </p>
          <button
            type="button"
            onClick={() => exitToNativeS1(LOGIN_URL)}
            className="inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
          >
            <LogIn size={16} />
            前往 S1 原页面登录
          </button>
        </>
      )}
    </section>
  )
}

function SyncSection({ active }: { active: boolean }) {
  const queryClient = useQueryClient()
  const session = useSession()
  const token = useQuery({ queryKey: ['app-token'], queryFn: getAppToken })
  const workerOrigin = useQuery({ queryKey: ['worker-origin'], queryFn: getWorkerOrigin })
  const [tokenDraft, setTokenDraft] = useState('')
  const [originDraft, setOriginDraft] = useState('')
  const [originDirty, setOriginDirty] = useState(false)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [healthText, setHealthText] = useState<string | null>(null)

  useEffect(() => {
    if (!active) {
      setTokenDraft('')
      setOriginDirty(false)
      setSavedNotice(null)
      setHealthText(null)
    }
  }, [active])

  const displayedOrigin = originDirty ? originDraft : (workerOrigin.data ?? DEFAULT_WORKER_ORIGIN)

  const saveTokenMutation = useMutation({
    mutationFn: async (value: string) => {
      await setAppToken(value === '' ? null : value)
      await queryClient.invalidateQueries({ queryKey: ['app-token'] })
      if (value && session.data?.uid != null) {
        requestHistorySync({ accountId: session.data.uid, pull: true })
      }
    },
    onSuccess: () => {
      setSavedNotice('同步令牌已保存到 GM 存储')
      setTokenDraft('')
    },
  })

  const saveOriginMutation = useMutation({
    mutationFn: async (value: string) => {
      const next = await setWorkerOrigin(value)
      await queryClient.invalidateQueries({ queryKey: ['worker-origin'] })
      return next
    },
    onSuccess: (next) => {
      setOriginDraft(next)
      setOriginDirty(false)
      setSavedNotice('同步服务地址已保存')
    },
  })

  const checkHealthMutation = useMutation({
    mutationFn: async () => apiFetch<{ ok: true; version: string }>('/api/health'),
    onSuccess: (data) => setHealthText(`连接正常（Worker v${data.version}）`),
    onError: (error) => setHealthText(`连接失败：${errorMessage(error)}`),
  })

  return (
    <section className="space-y-3">
      <h3 className="text-ui font-medium text-muted">跨设备历史同步</h3>
      <p className="text-meta leading-relaxed text-muted">
        同步令牌保存在脚本管理器（GM 存储）中，清理网站数据不会丢失；未填令牌时仍可本地浏览。
      </p>

      <div className="space-y-1.5">
        <p className="text-meta text-muted">同步令牌：{token.data ? '已保存' : '未保存'}</p>
        <div className="flex gap-2">
          <input
            type="password"
            value={tokenDraft}
            onChange={(event) => {
              setTokenDraft(event.target.value)
              setSavedNotice(null)
            }}
            placeholder="粘贴 ACCESS_TOKEN"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-3 py-2 text-body"
          />
          <button
            type="button"
            onClick={() => saveTokenMutation.mutate(tokenDraft.trim())}
            disabled={saveTokenMutation.isPending || tokenDraft.trim() === ''}
            className="rounded-md bg-accent-strong px-3 py-2 text-ui font-medium text-on-accent disabled:opacity-50"
          >
            保存
          </button>
        </div>
        {token.data ? (
          <button
            type="button"
            onClick={() => saveTokenMutation.mutate('')}
            disabled={saveTokenMutation.isPending}
            className="text-meta text-danger underline underline-offset-2"
          >
            清除同步令牌
          </button>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <p className="text-meta text-muted">同步服务地址（Cloudflare Worker）</p>
        <div className="flex gap-2">
          <input
            type="url"
            value={displayedOrigin}
            onChange={(event) => {
              setOriginDraft(event.target.value)
              setOriginDirty(true)
              setSavedNotice(null)
            }}
            placeholder={DEFAULT_WORKER_ORIGIN}
            autoComplete="off"
            className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-3 py-2 text-ui"
          />
          <button
            type="button"
            onClick={() => saveOriginMutation.mutate(displayedOrigin)}
            disabled={saveOriginMutation.isPending}
            className="rounded-md border border-line px-3 py-2 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light disabled:opacity-50"
          >
            保存
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => checkHealthMutation.mutate()}
            disabled={checkHealthMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-meta text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light disabled:opacity-50"
          >
            <RefreshCw size={14} className={checkHealthMutation.isPending ? 'animate-spin' : undefined} />
            测试同步服务连接
          </button>
          {healthText ? <span className="text-meta text-muted">{healthText}</span> : null}
        </div>
      </div>

      {savedNotice ? <p className="text-meta text-accent-strong">{savedNotice}</p> : null}
      {saveTokenMutation.isError ? (
        <p className="text-meta text-danger">{errorMessage(saveTokenMutation.error)}</p>
      ) : null}
      {saveOriginMutation.isError ? (
        <p className="text-meta text-danger">{errorMessage(saveOriginMutation.error)}</p>
      ) : null}
    </section>
  )
}

function HostSection() {
  return (
    <section className="space-y-2">
      <h3 className="text-ui font-medium text-muted">原站切换</h3>
      <p className="text-meta leading-relaxed text-muted">
        发帖、回复或需要登录/人机验证时可切回 S1 原页面，原页面右下角可随时一键返回阅读器。
      </p>
      <button
        type="button"
        onClick={() => exitToNativeS1()}
        className="inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
      >
        <ExternalLink size={16} />
        返回 S1 原页面
      </button>
    </section>
  )
}

function AboutSection() {
  const version = (import.meta.env.VITE_APP_VERSION as string | undefined) || pkg.version
  return (
    <section className="space-y-2">
      <h3 className="text-ui font-medium text-muted">关于</h3>
      <p className="text-meta text-muted">S1 Reader Userscript v{version}</p>
    </section>
  )
}

const FONT_SIZES = [15, 16, 17, 18]

function ReadingSection() {
  const prefs = usePrefs()

  return (
    <section className="space-y-3">
      <h3 className="text-ui font-medium text-muted">阅读</h3>

      <div className="flex items-center gap-2">
        <span className="text-ui text-text">正文字号</span>
        <div className="ml-auto flex gap-1">
          {FONT_SIZES.map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => savePrefs({ fontSize: size })}
              className={cn(
                'inline-flex size-11 items-center justify-center rounded-md border text-ui transition-colors duration-[var(--motion-press)]',
                prefs.fontSize === size
                  ? 'border-accent-strong font-medium text-accent-strong'
                  : 'border-line text-text hover:bg-panel-light active:bg-panel-light',
              )}
            >
              {size}
            </button>
          ))}
        </div>
      </div>

      <label className="flex items-center justify-between gap-3 text-ui text-text">
        <span>
          省流量模式
          <span className="mt-0.5 block text-meta text-muted">正文图片点击后才加载</span>
        </span>
        <input
          type="checkbox"
          checked={prefs.dataSaver}
          onChange={(event) => savePrefs({ dataSaver: event.target.checked })}
          className="size-5 shrink-0 accent-[var(--color-accent-strong)]"
        />
      </label>

      <label className="flex items-center justify-between gap-3 text-ui text-text">
        <span>
          横向滑动返回
          <span className="mt-0.5 block text-meta text-muted">
            详情页左右滑动回列表；与系统手势冲突时关闭
          </span>
        </span>
        <input
          type="checkbox"
          checked={prefs.edgeSwipe}
          onChange={(event) => savePrefs({ edgeSwipe: event.target.checked })}
          className="size-5 shrink-0 accent-[var(--color-accent-strong)]"
        />
      </label>
    </section>
  )
}

function StorageSection() {
  const [cleared, setCleared] = useState(false)
  const [busy, setBusy] = useState(false)

  const clear = async () => {
    setBusy(true)
    try {
      await clearImageDimensions()
      setCleared(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-2">
      <h3 className="text-ui font-medium text-muted">本地数据</h3>
      <p className="text-meta leading-relaxed text-muted">
        图片由浏览器原生 HTTP 缓存管理；本地仅保存图片宽高元数据以防长帖布局跳动（7 天自动过期）。
      </p>
      <button
        type="button"
        onClick={() => void clear()}
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light disabled:opacity-50"
      >
        <Trash2 size={16} />
        {cleared ? '图片尺寸缓存已清空' : '清空图片尺寸缓存'}
      </button>
    </section>
  )
}
