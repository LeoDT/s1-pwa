/**
 * 楼层定位：请求 goto=findpost 跟随重定向，优先从最终地址提取 page 与 #pid，
 * 若宿主环境未暴露重定向后的查询串，则回退解析落地页的分页信息。
 */
import { parsePage, parsePageInfo } from './parser/dom'
import { proxyFetch, upstreamUrl } from './proxy'

export interface LocatedPost {
  page: number
  pid: number
}

const cache = new Map<string, Promise<LocatedPost | null>>()

export function locatePid(tid: number, pid: number): Promise<LocatedPost | null> {
  const key = `${tid}:${pid}`
  const cached = cache.get(key)
  if (cached) return cached

  const pending = resolveLocate(tid, pid).catch((error: unknown) => {
    cache.delete(key)
    throw error
  })
  cache.set(key, pending)
  return pending
}

/** 从上游重定向地址里取 page 与 #pid；解析不了就退回第 1 页 */
export function parseLocatedUrl(target: string, fallbackPid: number): LocatedPost {
  const url = new URL(target)
  const page = Number.parseInt(url.searchParams.get('page') ?? '', 10)
  const pid = Number.parseInt(/#pid(\d+)/.exec(url.hash)?.[1] ?? '', 10)
  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    pid: Number.isFinite(pid) && pid > 0 ? pid : fallbackPid,
  }
}

async function resolveLocate(tid: number, pid: number): Promise<LocatedPost | null> {
  const result = await proxyFetch(
    upstreamUrl('forum.php', { mod: 'redirect', goto: 'findpost', ptid: tid, pid, mobile: 2 }),
  )
  const landed = new URL(result.url)
  const hasExplicitPage = landed.searchParams.has('page')
  const fromUrl = parseLocatedUrl(result.url, pid)
  if (hasExplicitPage) return fromUrl

  const parsed = parsePage(result.html, result.url)
  if (parsed.kind === 'message') return null
  const pageInfo = parsePageInfo(parsed, fromUrl.page)
  return { page: pageInfo.page, pid: fromUrl.pid }
}
