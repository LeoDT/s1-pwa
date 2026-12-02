import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, XCircle } from 'lucide-react'
import { apiFetch } from '@/lib/api'

const TOKEN_SWATCHES = [
  { name: 'canvas', className: 'bg-canvas' },
  { name: 'panel', className: 'bg-panel' },
  { name: 'panel-light', className: 'bg-panel-light' },
  { name: 'line', className: 'bg-line' },
  { name: 'accent', className: 'bg-accent' },
  { name: 'accent-strong', className: 'bg-accent-strong' },
  { name: 'flag', className: 'bg-flag' },
  { name: 'flag-strong', className: 'bg-flag-strong' },
  { name: 'text', className: 'bg-text' },
  { name: 'muted', className: 'bg-muted' },
  { name: 'link', className: 'bg-link' },
  { name: 'danger', className: 'bg-danger' },
]

export function StatusPage() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => apiFetch<{ ok: true; version: string }>('/api/health'),
  })

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h2 className="text-title font-semibold text-heading">运行诊断</h2>
        <p className="text-body leading-relaxed text-text">
          用于自检历史同步 Worker 连通性与主题设计令牌。
        </p>
      </section>

      <section className="space-y-2">
        <h3 className="text-ui font-medium text-muted">同步服务接口</h3>
        <CheckRow label="GET /api/health" state={health} />
      </section>

      <section className="space-y-2">
        <h3 className="text-ui font-medium text-muted">设计令牌</h3>
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
          {TOKEN_SWATCHES.map((swatch) => (
            <div key={swatch.name} className="overflow-hidden rounded-sm border border-line">
              <div className={`h-10 ${swatch.className}`} />
              <div className="bg-panel-light px-1 py-1 text-center text-meta text-muted">
                {swatch.name}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-1 rounded-md border border-line bg-panel-light p-3 text-ui leading-relaxed text-text">
        <p className="font-medium text-heading">同步令牌</p>
        <p>
          部署 Worker 时用 <code className="rounded bg-canvas px-1">wrangler secret put ACCESS_TOKEN</code> 设置，
          并在右上角「设置 → 跨设备历史同步」中填写。
        </p>
      </section>
    </div>
  )
}

interface CheckRowProps {
  label: string
  state: { isPending: boolean; isError: boolean; error: Error | null; data?: unknown }
}

function CheckRow({ label, state }: CheckRowProps) {
  const detail = state.isPending
    ? '请求中…'
    : state.isError
      ? (state.error?.message ?? '失败')
      : JSON.stringify(state.data)

  return (
    <div className="flex items-start gap-2 rounded-md border border-line px-3 py-2">
      {state.isError ? (
        <XCircle size={18} className="mt-0.5 shrink-0 text-danger" />
      ) : (
        <CheckCircle2
          size={18}
          className={`mt-0.5 shrink-0 ${state.isPending ? 'text-muted' : 'text-accent-strong'}`}
        />
      )}
      <div className="min-w-0">
        <p className="text-ui font-medium text-heading">{label}</p>
        <p className="break-all text-meta text-muted tnum">{detail}</p>
      </div>
    </div>
  )
}
