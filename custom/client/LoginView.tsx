import { type FormEvent, useState } from 'react'
import { CustomApiError, loginWithPassword } from './api'
import { type CustomLocale, tCustom } from './i18n'
import { type CustomUser } from './types'

interface LoginViewProps {
  locale: CustomLocale
  initialized: boolean
  onSuccess: (user: CustomUser) => void
}

/**
 * 自托管多用户登录页组件。
 * 在用户未认证前独立渲染，不加载上游主应用与任何配置数据。
 */
export function LoginView({ locale, initialized, onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setError(null)
    setSubmitting(true)
    try {
      const res = await loginWithPassword(username.trim(), password)
      onSuccess(res.user)
    } catch (err) {
      if (err instanceof CustomApiError) {
        setError(err.message)
      } else {
        setError(err instanceof Error ? err.message : '登录失败，请稍后重试')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8 bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
      <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900">
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="4" y="11" width="16" height="9" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </div>
          <h1 className="text-lg font-semibold tracking-tight">{tCustom(locale, 'appTitle')}</h1>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{tCustom(locale, 'loginSubtitle')}</p>
        </div>

        {!initialized && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            {tCustom(locale, 'notInitializedHint')}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="custom-login-username" className="mb-1.5 block text-xs font-medium text-gray-700 dark:text-gray-300">
              {tCustom(locale, 'username')}
            </label>
            <input
              id="custom-login-username"
              type="text"
              autoComplete="username"
              autoFocus
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={tCustom(locale, 'usernamePlaceholder')}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100"
            />
          </div>

          <div>
            <label htmlFor="custom-login-password" className="mb-1.5 block text-xs font-medium text-gray-700 dark:text-gray-300">
              {tCustom(locale, 'password')}
            </label>
            <input
              id="custom-login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={tCustom(locale, 'passwordPlaceholder')}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !username.trim() || !password}
            className="w-full rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
          >
            {submitting ? tCustom(locale, 'loggingIn') : tCustom(locale, 'loginButton')}
          </button>
        </form>
      </div>
    </div>
  )
}
