import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { createAppRouter } from '@/app/router'
import { ImageLightbox } from '@/components/ImageLightbox'
import { pruneImageDimensions } from '@/lib/imageDimensions'
import { applyPrefs, getPrefs } from '@/lib/prefs'
import { isVerificationRequired } from '@/lib/waf'
import {
  isReaderActivated,
  isUpstreamHost,
  isWafPage,
  markWafPageEncountered,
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
        retry: (failureCount, error) => !isVerificationRequired(error) && failureCount < 1,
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

function showDebugBanner(title: string, body: string, isError = false): void {
  try {
    const existing = document.getElementById('s1r-debug-banner')
    existing?.remove()
    const box = document.createElement('pre')
    box.id = 's1r-debug-banner'
    Object.assign(box.style, {
      position: 'fixed',
      left: '12px',
      right: '12px',
      top: 'calc(12px + env(safe-area-inset-top, 0px))',
      zIndex: '2147483647',
      maxHeight: '70vh',
      overflow: 'auto',
      margin: '0',
      padding: '10px 12px',
      borderRadius: '10px',
      background: isError ? '#9c2c2f' : '#3f3a35',
      color: '#fbfcf2',
      font: '12px/1.45 monospace',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-all',
      boxShadow: '0 4px 20px rgba(0, 0, 0, 0.35)',
    })
    box.textContent = `[${title}]\n${body}`
    ;(document.body ?? document.documentElement)?.appendChild(box)
  } catch {
    // ignore DOM errors during debug rendering
  }
}

function isDebugEnabled(): boolean {
  try {
    const url = new URL(window.location.href)
    return url.searchParams.get('s1r_debug') === '1' || url.hash.includes('s1r_debug=1')
  } catch {
    return false
  }
}

function boot(): void {
  const debugMode = isDebugEnabled()
  try {
    const waf = isWafPage()
    const activated = isReaderActivated()

    if (debugMode) {
      showDebugBanner(
        'S1 Reader Debug',
        JSON.stringify(
          {
            href: window.location.href,
            readyState: document.readyState,
            waf,
            activated,
            hasBody: Boolean(document.body),
            hasGm: typeof globalThis.GM !== 'undefined',
            ua: navigator.userAgent,
          },
          null,
          2,
        ),
      )
    }

    // 命中 S1 阿里云 ESA 滑块页时直接放行，确保用户能完成验证
    if (waf) {
      markWafPageEncountered()
      return
    }

    // 本地开发（vite dev，不在 stage1st.com）直接挂载到 #root
    if (!isUpstreamHost()) {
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

    if (!activated) {
      mountEntryLauncher()
      return
    }

    const container = takeoverDocument(appCss)
    mountApp(container)
  } catch (error) {
    const text =
      error instanceof Error
        ? `${error.name}: ${error.message}\n${error.stack ?? ''}`
        : String(error)
    showDebugBanner('S1 Reader 启动异常', text, true)
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true })
} else {
  boot()
}
