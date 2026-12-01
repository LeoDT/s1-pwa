import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { createAppRouter } from '@/app/router'
import { ImageLightbox } from '@/components/ImageLightbox'
import { pruneImageDimensions } from '@/lib/imageDimensions'
import { applyPrefs, getPrefs } from '@/lib/prefs'
import {
  isReaderActivated,
  isWafPage,
  mountEntryLauncher,
  takeoverDocument,
} from '@/userscript/host'
import appCss from '@/styles/tokens.css?inline'

function mountApp(container: HTMLElement): void {
  applyPrefs(getPrefs())
  void pruneImageDimensions().catch(() => undefined)

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
      },
    },
  })

  const router = createAppRouter()

  createRoot(container).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        {/* 应用级单例：不属于任何页面/内容节点 */}
        <ImageLightbox />
      </QueryClientProvider>
    </StrictMode>,
  )
}

function boot(): void {
  // 命中 S1 阿里云 ESA 滑块页时直接放行，确保用户能完成验证
  if (isWafPage()) return

  // 本地开发（vite dev，不在 stage1st.com）直接挂载到 #root
  const isUpstreamHost =
    window.location.hostname === 'stage1st.com' ||
    window.location.hostname.endsWith('.stage1st.com')

  if (!isUpstreamHost) {
    const devRoot = document.getElementById('root')
    if (devRoot) {
      const style = document.createElement('style')
      style.setAttribute('data-s1r-style', '1')
      style.textContent = appCss
      document.head.appendChild(style)
      mountApp(devRoot)
      return
    }
  }

  if (!isReaderActivated()) {
    mountEntryLauncher()
    return
  }

  const container = takeoverDocument(appCss)
  mountApp(container)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}
