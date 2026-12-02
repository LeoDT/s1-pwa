import type { ReactNode } from 'react'

/**
 * 油猴模式下同步令牌只影响跨设备阅读历史，不再阻塞浏览；
 * 保留 Gate 壳层以维持路由树结构不变。
 */
export function Gate({ children }: { children: ReactNode }) {
  return <>{children}</>
}
