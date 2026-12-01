import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useParams,
  useRouterState,
} from '@tanstack/react-router'
import { resolveInitialRoute, saveLastRoute } from '@/userscript/host'
import { Shell } from './shell'
import { Gate } from './gate'
import { ChromeProvider } from './chrome'
import { StatusPage } from '@/features/status/StatusPage'
import { BrowseView } from '@/features/browse/BrowseView'
import { HistorySync } from '@/features/progress/HistorySync'
import { useBoards } from '@/features/browse/queries'
import { ListSkeleton, EmptyState } from '@/components/states'
import { useDeferredLoading } from '@/lib/useDeferredLoading'

const rootRoute = createRootRoute({
  component: () => (
    <ChromeProvider>
      <Shell>
        <Gate>
          <HistorySync />
          <Outlet />
        </Gate>
      </Shell>
    </ChromeProvider>
  ),
})

function IndexRoute() {
  const boards = useBoards()
  const showPending = useDeferredLoading(boards.isPending)
  if (boards.isPending) return showPending ? <ListSkeleton rows={5} /> : null
  const first = boards.data?.[0]
  if (!first) return <EmptyState text="还没有常用板块，去「设置 → 常用板块」添加" />
  return <Navigate to="/f/$fid" params={{ fid: String(first.fid) }} replace />
}

export function BrowseRoute() {
  const params = useParams({ strict: false }) as { fid?: string; tid?: string; page?: string }
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const fid = params.fid === undefined ? undefined : Number.parseInt(params.fid, 10)
  const tid = params.tid === undefined ? undefined : Number.parseInt(params.tid, 10)
  const page = Number.parseInt(params.page ?? '1', 10) || 1
  if (fid !== undefined && (!Number.isSafeInteger(fid) || fid <= 0)) return <EmptyState text="板块参数不正确" />
  if (tid !== undefined && (!Number.isSafeInteger(tid) || tid <= 0)) return <EmptyState text="帖子参数不正确" />

  return <BrowseView fid={fid} tid={tid} page={page} fromHistory={pathname.startsWith('/history')} />
}

const browseRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'browse',
  component: BrowseRoute,
})

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: IndexRoute }),
  browseRoute.addChildren([
    createRoute({ getParentRoute: () => browseRoute, path: '/f/$fid' }),
    createRoute({ getParentRoute: () => browseRoute, path: '/t/$tid' }),
    createRoute({ getParentRoute: () => browseRoute, path: '/t/$tid/$page' }),
    createRoute({ getParentRoute: () => browseRoute, path: '/history' }),
    createRoute({ getParentRoute: () => browseRoute, path: '/history/t/$tid' }),
    createRoute({ getParentRoute: () => browseRoute, path: '/history/t/$tid/$page' }),
  ]),
  createRoute({ getParentRoute: () => rootRoute, path: '/debug', component: StatusPage }),
])

/**
 * 纯 JS 查询串解析/序列化，绕开 Firefox Tampermonkey 沙箱下
 * Xray-wrapped `URLSearchParams.prototype.entries()` 不可迭代的已知问题。
 */
export function parseSearchString(searchStr: string): Record<string, unknown> {
  const raw = searchStr.startsWith('?') ? searchStr.slice(1) : searchStr
  if (!raw) return {}
  const result: Record<string, unknown> = {}
  for (const part of raw.split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    const rawKey = eq === -1 ? part : part.slice(0, eq)
    const rawVal = eq === -1 ? '' : part.slice(eq + 1)
    let key: string
    let val: string
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '))
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '))
    } catch {
      key = rawKey
      val = rawVal
    }
    const existing = result[key]
    if (existing === undefined) result[key] = val
    else if (Array.isArray(existing)) existing.push(val)
    else result[key] = [existing, val]
  }
  return result
}

export function stringifySearchObject(search: Record<string, unknown>): string {
  const pairs: string[] = []
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined) {
          pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`)
        }
      }
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    }
  }
  return pairs.length > 0 ? `?${pairs.join('&')}` : ''
}

export function createAppRouter(initialEntry?: string) {
  const memoryHistory = createMemoryHistory({
    initialEntries: [initialEntry ?? resolveInitialRoute()],
  })
  const instance = createRouter({
    routeTree,
    history: memoryHistory,
    parseSearch: parseSearchString,
    stringifySearch: stringifySearchObject,
    defaultPreload: 'intent',
  })
  instance.subscribe('onResolved', (event) => {
    saveLastRoute(event.toLocation.pathname)
  })
  return instance
}

export const router = createAppRouter('/')

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
