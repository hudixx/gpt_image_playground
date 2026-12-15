import { type CustomLocale, tCustom } from './i18n'

interface MigrationModalProps {
  locale: CustomLocale
  profileCount: number
  legacyDb: {
    hasLegacyHistory: boolean
    taskCount: number
    conversationCount: number
  }
  migrating: boolean
  error: string | null
  onConfirm: () => void
  onSkip: () => void
}

/**
 * 首次登录旧浏览器缓存迁移确认弹窗。
 * 仅在服务端用户 JSON 为空且检测到浏览器存在旧版配置时展示，避免静默误吞他人本地配置。
 */
export function MigrationModal({
  locale,
  profileCount,
  legacyDb,
  migrating,
  error,
  onConfirm,
  onSkip,
}: MigrationModalProps) {
  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-8 bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
      <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        <h2 className="text-base font-semibold">{tCustom(locale, 'migrationTitle')}</h2>

        <div className="mt-3 space-y-2.5 text-xs leading-relaxed text-gray-600 dark:text-gray-300">
          <p>{tCustom(locale, 'migrationDesc', { count: profileCount })}</p>
          <p>{tCustom(locale, 'migrationApiKeyNote')}</p>
          {legacyDb.hasLegacyHistory && (
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-200">
              {tCustom(locale, 'migrationLegacyDbHint', {
                tasks: legacyDb.taskCount,
                convs: legacyDb.conversationCount,
              })}
            </div>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={migrating}
            onClick={onSkip}
            className="rounded-lg border border-gray-300 px-3.5 py-2 text-xs font-medium text-gray-700 transition hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            {tCustom(locale, 'migrationSkip')}
          </button>
          <button
            type="button"
            disabled={migrating}
            onClick={onConfirm}
            className="rounded-lg bg-gray-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-gray-800 disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
          >
            {migrating ? tCustom(locale, 'migrating') : tCustom(locale, 'migrationConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
