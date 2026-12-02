import pkg from '../../package.json'
import type { CoreDeps } from './env'
import { applyCors, checkAppToken, fail, handleCorsPreflight, json } from './http'
import { clearHistory, deleteHistory, historyIndex, listHistory, putHistory } from './history'
import { compileRoutes, type Route } from './route'

export const VERSION: string = pkg.version

const routes: Route[] = [
  {
    method: 'GET',
    path: '/api/health',
    public: true,
    handler: () => json({ ok: true, version: VERSION }),
  },
  {
    method: 'GET',
    path: '/api/history',
    handler: listHistory,
  },
  {
    method: 'DELETE',
    path: '/api/history',
    handler: clearHistory,
  },
  {
    method: 'GET',
    path: '/api/history/index',
    handler: historyIndex,
  },
  {
    method: 'PUT',
    path: '/api/history/:tid',
    handler: putHistory,
  },
  {
    method: 'DELETE',
    path: '/api/history/:tid',
    handler: deleteHistory,
  },
]

const routeTable = compileRoutes(routes)

/** 仅健康检查与阅读历史接口开放给油猴跨站调用。 */
export function isCorsPath(path: string): boolean {
  return path === '/api/health' || path === '/api/history' || path.startsWith('/api/history/')
}

export async function handleApi(request: Request, deps: CoreDeps): Promise<Response> {
  const started = Date.now()
  const url = new URL(request.url)
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname
  const corsEnabled = isCorsPath(path)
  const finish = (response: Response) => logged(request, url, corsEnabled ? applyCors(response, request) : response, started)

  const matchedMethods: string[] = []
  let matchedRoute: (typeof routeTable)[number] | null = null
  let matchedParams: Record<string, string> | null = null

  for (const route of routeTable) {
    const params = route.match(path)
    if (!params) continue
    matchedMethods.push(route.method)
    if (route.method === request.method) {
      matchedRoute = route
      matchedParams = params
    }
  }

  if (request.method === 'OPTIONS' && corsEnabled && matchedMethods.length > 0) {
    return logged(request, url, handleCorsPreflight(request, matchedMethods), started)
  }

  if (matchedRoute && matchedParams) {
    if (!matchedRoute.public) {
      const denied = checkAppToken(request, deps.env)
      if (denied) return finish(denied)
    }
    const response = await matchedRoute.handler(request, deps, url, matchedParams)
    return finish(response)
  }

  // 路径存在但方法不对时给出 405，便于排查
  if (matchedMethods.length > 0) return finish(fail(405, 'method_not_allowed', '不支持的请求方法'))

  return finish(fail(404, 'not_found', '未知接口'))
}

/**
 * 结构化请求日志。只记路径、状态与耗时；不记查询串（含 tid/pid）、不记任何请求头。
 */
function logged(request: Request, url: URL, response: Response, started: number): Response {
  console.log(
    JSON.stringify({
      path: url.pathname,
      method: request.method,
      status: response.status,
      error: response.headers.get('x-s1-error') ?? undefined,
      ms: Date.now() - started,
    }),
  )
  return response
}
