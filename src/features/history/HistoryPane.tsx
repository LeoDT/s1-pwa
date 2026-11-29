import { useCallback, useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LogIn, Trash2 } from 'lucide-react'
import type { ProgressRow } from '@shared/types'
import { progressUpdatedAt } from '@shared/progress'
import { EmptyState, ErrorState, ListSkeleton } from '@/components/states'
import { useSetSettingsOpen } from '@/app/chrome'
import { useSession } from '@/features/auth/useSession'
import { BoardTabs } from '@/features/browse/BoardTabs'
import { useBrowseKeyboard, useListKeyboard } from '@/features/browse/BrowseKeyboard'
import { ListRow } from '@/features/browse/ListRow'
import { useBoards } from '@/features/browse/queries'
import { ApiError } from '@/lib/api'
import { errorMessage } from '@/lib/errors'
import { clearThreadFocus, markFromList, setThreadFocus } from '@/lib/navigation'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { PULL_THRESHOLD, usePullToRefresh } from '@/lib/usePullToRefresh'
import { cn } from '@/lib/utils'
import { useDeferredLoading } from '@/lib/useDeferredLoading'
import { useListRefresh } from '@/lib/useListRefresh'
import { requestHistorySync } from '@/lib/progressEvents'
import {
  clearProgress,
  clearServerHistory,
  fetchHistory,
  mergeProgress,
  deleteServerProgress,
  loadProgress,
  removeProgress,
  subscribeProgress,
} from '@/lib/progress'

const AUTH_CODES = new Set(['auth_required', 'token_required', 'token_invalid'])

function isAuthError(error: unknown): boolean {
  return error instanceof ApiError && AUTH_CODES.has(error.code)
}

/** History reads are local-only; remote synchronization is owned by the app-level sync service. */
async function loadHistory(): Promise<ProgressRow[]> {
  return loadProgress()
}

interface HistoryPaneProps {
  /** 大屏：当前从历史里打开的帖子，用于激活态 */
  activeTid?: number
  visible?: boolean
}

/**
 * 浏览历史列表：复用板块列表的左栏/整屏位置与底部板块条，
 * 点击条目直接回到上次楼层（docs/navigation.md §4.1）。
 */
export function HistoryPane({ activeTid, visible = true }: HistoryPaneProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const boards = useBoards()
  const session = useSession()
  const setSettingsOpen = useSetSettingsOpen()
  const { focusedTid, boardCandidate, setRegion } = useBrowseKeyboard()
  const wide = useMediaQuery('(min-width: 1024px)')

  const scrollRef = useRef<HTMLDivElement>(null)
  const uid = session.data?.uid
  const accountId = uid ?? 'unknown'
  const identity = String(accountId)

  useEffect(() => {
    if (visible && uid != null) requestHistorySync({ accountId: uid, pull: true, ifStale: true })
  }, [uid, visible])

  useEffect(() => subscribeProgress(() => {
    void queryClient.invalidateQueries({ queryKey: ['history', accountId] })
  }), [accountId, queryClient])

  // 未登录时历史接口必然 401，直接用引导代替请求
  const guest = session.isSuccess && session.data === null

  const history = useQuery<ProgressRow[]>({
    queryKey: ['history', accountId],
    queryFn: loadHistory,
    staleTime: 60 * 1000,
    enabled: !guest && session.isSuccess,
  })

  const fetchLatestHistory = useCallback(async () => {
    try {
      return await fetchHistory(50)
    } catch (error) {
      if (isAuthError(error)) throw error
      return loadProgress()
    }
  }, [])
  const commitHistory = useCallback(async (rows: ProgressRow[], isCurrent: () => boolean) => {
    await mergeProgress(rows, isCurrent)
    if (!isCurrent()) return
    const local = await loadProgress()
    if (!isCurrent()) return
    queryClient.setQueryData(['history', accountId], local)
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [accountId, queryClient])
  const { refresh, refreshing, error: refreshError } = useListRefresh(
    ['history', accountId], identity, fetchLatestHistory, commitHistory,
  )

  const pullState = usePullToRefresh(scrollRef, refresh, visible && !wide)
  const pull = pullState.pull
  const deferredRefreshing = useDeferredLoading(refreshing || pullState.refreshing)
  const deferredPending = useDeferredLoading(history.isPending)

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['history'] })
    void queryClient.invalidateQueries({ queryKey: ['progress-index'] })
  }

  const remove = useMutation({
    mutationFn: async (tid: number) => {
      await deleteServerProgress(tid)
      await removeProgress(tid)
    },
    onSuccess: invalidate,
  })

  const clear = useMutation({
    mutationFn: async () => {
      await clearServerHistory()
      await clearProgress()
    },
    onSuccess: invalidate,
  })

  const items = guest ? [] : (history.data ?? [])
  const error = remove.error ?? clear.error

  const loginButton = (
    <button
      type="button"
      onClick={() => setSettingsOpen(true)}
      className="inline-flex items-center gap-2 rounded-md border border-line px-3 py-2 text-ui text-text transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light"
    >
      <LogIn size={16} />
      去登录
    </button>
  )

  const open = (row: ProgressRow) => {
    markFromList()
    setRegion('content')
    const page = row.position?.page ?? 1
    const pid = row.position?.pid
    clearThreadFocus()
    if (pid) setThreadFocus(row.tid, page, pid)

    if (page > 1) {
      void navigate({
        to: '/history/t/$tid/$page',
        params: { tid: String(row.tid), page: String(page) },
        replace: wide,
      })
      return
    }
    void navigate({ to: '/history/t/$tid', params: { tid: String(row.tid) }, replace: wide })
  }

  useListKeyboard({
    tids: items.map((row) => row.tid),
    onOpen: (tid) => {
      const row = items.find((item) => item.tid === tid)
      if (row) open(row)
    },
    onRefresh: refresh,
    scrollRef,
  })

  return (
    <div className="relative h-full min-h-0 bg-canvas">
      <div
        ref={scrollRef}
        className="h-full overflow-y-auto overscroll-contain pb-[calc(var(--bar-h)+env(safe-area-inset-bottom))]"
      >
        <div
          className="flex items-center justify-center overflow-hidden text-meta text-muted"
          style={{ height: pull }}
        >
          {pull > 0 || deferredRefreshing
            ? deferredRefreshing
              ? '刷新中…'
              : pull >= PULL_THRESHOLD
                ? '松开刷新'
                : '下拉刷新'
            : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2">
          <span className="text-ui font-medium text-accent-strong">浏览历史</span>
          {items.length > 0 ? (
            <button
              type="button"
              disabled={clear.isPending}
              onClick={() => {
                if (window.confirm('清空全部阅读历史？此操作不可撤销。')) clear.mutate()
              }}
              className="inline-flex min-h-11 items-center rounded-md px-3 text-meta text-danger transition-colors duration-[var(--motion-press)] hover:bg-panel-light active:bg-panel-light disabled:opacity-50"
            >
              清空
            </button>
          ) : null}
        </div>

        {guest ? (
          <EmptyState text="登录后可跨设备同步阅读历史" action={loginButton} />
        ) : session.isError ? (
          <ErrorState
            message={errorMessage(session.error)}
            error={session.error}
            onRetry={() => void session.refetch()}
          />
        ) : (
          <>
            {error ? <p className="px-4 py-2 text-meta text-danger">{errorMessage(error)}</p> : null}

            {deferredPending ? <ListSkeleton rows={6} /> : null}

            {refreshError ? (
              <p className="px-4 py-2 text-meta text-danger">刷新失败：{errorMessage(refreshError)}</p>
            ) : null}

            {history.isError ? (
              <ErrorState
                message={errorMessage(history.error)}
                error={history.error}
                onRetry={() => void history.refetch()}
                action={isAuthError(history.error) ? loginButton : undefined}
              />
            ) : null}

            {history.isSuccess && items.length === 0 ? (
              <EmptyState text="还没有阅读记录，去板块列表打开一个帖子吧" />
            ) : null}

            {items.length > 0 ? (
              <div className="divide-y divide-line">
                {items.map((row) => {
                  const active = row.tid === activeTid
                  return (
                    <ListRow
                      key={row.tid}
                      active={active}
                      focused={row.tid === focusedTid}
                      badgeAccent={active}
                      badgeLabel={row.position?.floor ? `读到第 ${row.position.floor} 楼` : '未记录楼层'}
                      badge={
                        <span
                          className={cn(
                            'text-meta font-medium tnum',
                            active ? 'text-accent-strong' : 'text-text',
                          )}
                        >
                          {row.position?.floor ?? '—'}
                        </span>
                      }
                      title={row.title || '（无标题）'}
                      meta={[row.forumName, formatWhen(progressUpdatedAt(row))].filter(Boolean).join(' · ')}
                      onOpen={() => open(row)}
                      action={
                        <button
                          type="button"
                          aria-label="删除这条记录"
                          title="删除"
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(row.tid)}
                          className="inline-flex size-11 items-center justify-center rounded-md text-muted transition-colors duration-[var(--motion-press)] hover:bg-panel hover:text-danger active:bg-panel"
                        >
                          <Trash2 size={15} />
                        </button>
                      }
                    />
                  )
                })}
              </div>
            ) : null}
          </>
        )}
      </div>

      <BoardTabs
        boards={boards.data ?? []}
        candidateFid={boardCandidate}
        onRefresh={refresh}
        refreshing={refreshing || pullState.refreshing}
        onSelect={(fid) =>
          void navigate({ to: '/f/$fid', params: { fid: String(fid) }, replace: true })
        }
      />
    </div>
  )
}

function formatWhen(ms: number): string {
  const date = new Date(ms)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}
