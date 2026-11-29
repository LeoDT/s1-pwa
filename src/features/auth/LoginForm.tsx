import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Session } from '@shared/types'
import { fetchLoginPage, submitLogin, type LoginInput } from '@/lib/session'
import { errorMessage } from '@/lib/errors'
import { isVerificationRequired } from '@/lib/verification'
import { VerificationButton } from '@/components/VerificationButton'
import { useDeferredLoading } from '@/lib/useDeferredLoading'

const LOCK_KEY = 's1r:loginBlockedUntil'
const LOCK_MS = 15 * 60 * 1000

/** S1 连续登录失败会按 IP 锁 15 分钟；锁定期内不再发请求，避免雪上加霜 */
function useLoginLock(markBlocked: boolean) {
  const [blockedUntil, setBlockedUntil] = useState(() => {
    const raw = Number.parseInt(localStorage.getItem(LOCK_KEY) ?? '', 10)
    return Number.isFinite(raw) && raw > Date.now() ? raw : 0
  })

  useEffect(() => {
    if (!markBlocked) return
    const until = Date.now() + LOCK_MS
    localStorage.setItem(LOCK_KEY, String(until))
    setBlockedUntil(until)
  }, [markBlocked])

  useEffect(() => {
    if (!blockedUntil) return
    const timer = setTimeout(() => {
      localStorage.removeItem(LOCK_KEY)
      setBlockedUntil(0)
    }, Math.max(0, blockedUntil - Date.now()))
    return () => clearTimeout(timer)
  }, [blockedUntil])

  const remainingMinutes = blockedUntil ? Math.ceil((blockedUntil - Date.now()) / 60000) : 0
  return { blockedUntil, remainingMinutes }
}

/**
 * S1 登录表单，嵌在设置的「账号」区块里（docs/design-system.md §5.8）。
 * 成功后由调用方收起；不负责路由，也不假设自己在一个独立页面上。
 */
export function LoginForm({ onSuccess }: { onSuccess: () => void }) {
  const queryClient = useQueryClient()
  const loginPage = useQuery({
    queryKey: ['login-page'],
    queryFn: fetchLoginPage,
    staleTime: 0,
    gcTime: 0,
    retry: 1,
  })

  const [values, setValues] = useState<LoginInput>({
    username: '',
    password: '',
    questionid: '0',
    answer: '',
  })

  const [throttled, setThrottled] = useState(false)
  const lock = useLoginLock(throttled)
  const showLoginPagePending = useDeferredLoading(loginPage.isPending)

  const mutation = useMutation({
    mutationFn: async (input: LoginInput) => {
      if (!loginPage.data) throw new Error('登录表单尚未就绪')
      return submitLogin(loginPage.data.form, input, loginPage.data.route)
    },
    onError: (error) => {
      setThrottled(/次数过多|稍后再试|频繁/.test(errorMessage(error)))
    },
    onSuccess: (session: Session) => {
      // 立刻写入会话缓存，避免账号区块在探针回来前闪回「未登录」
      queryClient.setQueryData(['session'], session)
      onSuccess()
      // 登录页即将卸载，不再重取；其余缓存按新身份刷新。
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] !== 'login-page',
      })
    },
  })

  const showMutationPending = useDeferredLoading(mutation.isPending)
  const question = loginPage.data?.form.question ?? []
  const needsAnswer = values.questionid !== undefined && values.questionid !== '0'

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        mutation.mutate(values)
      }}
    >
      <p className="text-meta leading-relaxed text-muted">
        凭证只存本机（服务端仅转发，不落盘）。账号若设置过安全提问，必须选对问题并填写答案，否则会计入失败次数。
      </p>

      {showLoginPagePending ? <p className="text-ui text-muted">正在读取登录页…</p> : null}

      {loginPage.isError ? (
        <div className="space-y-2 rounded-md border border-line bg-panel-light p-3">
          <p className="text-ui text-danger">{errorMessage(loginPage.error)}</p>
          {isVerificationRequired(loginPage.error) ? (
            <VerificationButton onVerified={() => void loginPage.refetch()} />
          ) : (
            <button
              type="button"
              onClick={() => void loginPage.refetch()}
              className="rounded-md border border-line bg-canvas px-3 py-1.5 text-ui"
            >
              重试
            </button>
          )}
        </div>
      ) : null}

      {loginPage.data ? (
        <>
          <Field label="用户名">
            <input
              type="text"
              autoComplete="username"
              value={values.username}
              onChange={(event) => setValues((prev) => ({ ...prev, username: event.target.value }))}
              className={inputClass}
            />
          </Field>

          <Field label="密码">
            <input
              type="password"
              autoComplete="current-password"
              value={values.password}
              onChange={(event) => setValues((prev) => ({ ...prev, password: event.target.value }))}
              className={inputClass}
            />
          </Field>

          <Field label="安全提问">
            <select
              value={values.questionid}
              onChange={(event) =>
                setValues((prev) => ({ ...prev, questionid: event.target.value }))
              }
              className={inputClass}
            >
              {question.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>

          {needsAnswer ? (
            <Field label="安全提问答案">
              <input
                type="text"
                autoComplete="off"
                value={values.answer}
                onChange={(event) => setValues((prev) => ({ ...prev, answer: event.target.value }))}
                className={inputClass}
              />
            </Field>
          ) : null}

          {loginPage.data.form.captcha ? (
            <p className="rounded-md border border-line bg-panel-light p-3 text-ui text-danger">
              当前需要验证码：请先用浏览器登录一次 stage1st.com，再回来重试。
            </p>
          ) : null}

          {mutation.isError ? (
            <div className="space-y-2">
              <p className="text-ui text-danger">{errorMessage(mutation.error)}</p>
              {isVerificationRequired(mutation.error) ? (
                <VerificationButton onVerified={() => { mutation.reset(); void loginPage.refetch() }} />
              ) : (
                <button
                  type="button"
                  disabled={loginPage.isFetching}
                  onClick={() => { mutation.reset(); void loginPage.refetch() }}
                  className="min-h-11 rounded-md border border-line px-3 py-2 text-ui"
                >
                  重新读取登录表单
                </button>
              )}
            </div>
          ) : null}

          {lock.remainingMinutes > 0 ? (
            <p className="rounded-md border border-line bg-panel-light p-3 text-ui text-danger">
              S1 暂时锁定登录（密码错误次数过多），约 {lock.remainingMinutes} 分钟后可重试。
              请确认账号、密码以及<strong className="font-medium">安全提问</strong>都已填对——
              账号设置过安全提问时，选错问题同样会被计为失败。
            </p>
          ) : null}

          <button
            type="submit"
            disabled={
              mutation.isPending ||
              loginPage.isFetching ||
              lock.remainingMinutes > 0 ||
              values.username === '' ||
              values.password === ''
            }
            className="w-full rounded-md bg-accent-strong px-3 py-2.5 text-body font-medium text-on-accent active:opacity-90 disabled:opacity-50"
          >
            {showMutationPending ? '登录中…' : '登录'}
          </button>
        </>
      ) : null}
    </form>
  )
}

const inputClass =
  'w-full rounded-md border border-line bg-canvas px-3 py-2 text-body text-text'

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-ui text-muted">{label}</span>
      {children}
    </label>
  )
}
