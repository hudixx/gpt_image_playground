import { type ComponentType, useEffect, useRef, useState } from 'react'
import { registerAgentTextRequestPreparer } from '../../src/lib/agentTextRequest'
import { setDbNameSuffix } from '../../src/lib/idb'
import { createTextRequestPreparer } from './agent/prepareTextRequest'
import { CustomApiError, fetchAuthMe, fetchRemoteConfig, logoutSession, saveRemoteConfig } from './api'
import { clearLegacyLocalConfig, extractLegacyLocalServerConfig } from './configPartition'
import { resolveCustomLocale, tCustom } from './i18n'
import { detectLegacyIndexedDbHistory } from './legacyDbCheck'
import { LoginView } from './LoginView'
import { MigrationModal } from './MigrationModal'
import { bindUnloadFlush, CustomRemoteStorageController } from './remoteStorage'
import { type CustomUser, type RemoteConfigResponse, type RemoteStorageSnapshot } from './types'
import { UserFloatingMenu } from './UserFloatingMenu'

type ShellPhase =
  | { kind: 'checking' }
  | { kind: 'login'; initialized: boolean }
  | { kind: 'config_error'; user: CustomUser; message: string; isSyntaxError: boolean }
  | {
      kind: 'migration'
      user: CustomUser
      legacyServerConfig: Record<string, unknown>
      profileCount: number
      legacyDb: { hasLegacyHistory: boolean; taskCount: number; conversationCount: number }
    }
  | { kind: 'loading_app'; user: CustomUser }
  | { kind: 'ready'; user: CustomUser; AppComponent: ComponentType }

/**
 * 自托管多用户外壳协调组件：
 * 1. 先检查会话状态；未登录仅渲染登录页，绝不加载上游 App 与 store
 * 2. 登录成功后预拉取用户专属 JSON 配置；若服务端为空且本地有旧缓存，弹出迁移确认
 * 3. 在动态 import 上游 App 前，完成 IndexedDB 用户隔离后缀与内存存储适配器挂载
 * 4. 挂载上游 App 并叠加独立悬浮用户胶囊与冲突/异常提示弹窗
 */
export function CustomAuthShell() {
  const [locale] = useState(() => resolveCustomLocale())
  const [phase, setPhase] = useState<ShellPhase>({ kind: 'checking' })
  const [migrating, setMigrating] = useState(false)
  const [migrationError, setMigrationError] = useState<string | null>(null)
  const [syncSnapshot, setSyncSnapshot] = useState<RemoteStorageSnapshot>({
    status: 'idle',
    revision: null,
    updatedAt: null,
    errorMessage: null,
    conflictRemote: null,
  })

  const controllerRef = useRef<CustomRemoteStorageController | null>(null)
  const cleanupFnsRef = useRef<Array<() => void>>([])

  /** 挂载存储适配器与 IndexedDB 隔离后缀后，动态加载并启动上游主应用 */
  async function launchUpstreamApp(user: CustomUser, remoteConfig: RemoteConfigResponse) {
    setPhase({ kind: 'loading_app', user })

    // 1. 按当前登录用户 ID 隔离浏览器本地 IndexedDB 工作区
    setDbNameSuffix(user.id)
    // 压缩缓存仅属于本次登录，必须在应用恢复 Agent 任务前就绪。
    registerAgentTextRequestPreparer(createTextRequestPreparer())

    // 2. 在加载上游 store 之前先安装自定义存储适配器，确保 Zustand 首次水合直接读取服务端内存配置
    const controller = new CustomRemoteStorageController(user.id, remoteConfig)
    controller.installGlobalHook()
    controllerRef.current = controller
    setSyncSnapshot(controller.getSnapshot())

    const unsub = controller.subscribe((snap) => setSyncSnapshot(snap))
    const unbindUnload = bindUnloadFlush(controller)
    cleanupFnsRef.current.push(unsub, unbindUnload)

    // 3. 动态加载上游 App，确保 useStore 此时才完成首次模块求值与水合
    const mod = await import('../../src/App')
    setPhase({ kind: 'ready', user, AppComponent: mod.default })
  }

  /** 为已认证用户拉取服务端 JSON 配置，并在需要时进入首次旧缓存迁移确认流程 */
  async function prepareAuthenticatedUser(user: CustomUser) {
    try {
      const remote = await fetchRemoteConfig()

      // 若服务端尚无配置文件且浏览器存在旧版 localStorage 配置，先由用户确认是否迁移
      if (!remote.exists) {
        const legacy = extractLegacyLocalServerConfig()
        if (legacy) {
          const legacyDb = await detectLegacyIndexedDbHistory()
          setMigrationError(null)
          setPhase({
            kind: 'migration',
            user,
            legacyServerConfig: legacy.serverConfig,
            profileCount: legacy.profileCount,
            legacyDb,
          })
          return
        }
      }

      await launchUpstreamApp(user, remote)
    } catch (err) {
      if (err instanceof CustomApiError && err.status === 401) {
        setPhase({ kind: 'login', initialized: true })
        return
      }
      const isSyntaxError = err instanceof CustomApiError && err.status === 422 && err.code === 'CONFIG_SYNTAX_ERROR'
      const message = err instanceof Error ? err.message : tCustom(locale, 'loadConfigFailed')
      setPhase({ kind: 'config_error', user, message, isSyntaxError })
    }
  }

  /** 首次挂载时探测当前会话状态 */
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const me = await fetchAuthMe()
        if (cancelled) return
        if (!me.authenticated || !me.user) {
          setPhase({ kind: 'login', initialized: me.initialized })
          return
        }
        await prepareAuthenticatedUser(me.user)
      } catch {
        if (!cancelled) {
          setPhase({ kind: 'login', initialized: true })
        }
      }
    })()

    return () => {
      cancelled = true
      for (const fn of cleanupFnsRef.current) fn()
      cleanupFnsRef.current = []
      controllerRef.current?.dispose()
      controllerRef.current = null
    }
  }, [])

  /** 确认将旧版浏览器配置迁入服务端 JSON，并清理浏览器明文旧缓存 */
  async function handleConfirmMigration() {
    if (phase.kind !== 'migration') return
    setMigrating(true)
    setMigrationError(null)
    try {
      const saved = await saveRemoteConfig(phase.legacyServerConfig, null)
      clearLegacyLocalConfig()
      await launchUpstreamApp(phase.user, {
        exists: true,
        data: phase.legacyServerConfig,
        revision: saved.revision,
        updatedAt: saved.updatedAt,
      })
    } catch (err) {
      setMigrationError(err instanceof Error ? err.message : '导入失败，请稍后重试')
    } finally {
      setMigrating(false)
    }
  }

  /** 跳过旧缓存迁移，直接以空白服务端配置启动 */
  async function handleSkipMigration() {
    if (phase.kind !== 'migration') return
    await launchUpstreamApp(phase.user, {
      exists: false,
      data: null,
      revision: null,
      updatedAt: null,
    })
  }

  /** 重新加载服务端最新配置（先校验服务端可读，再干净刷新页面彻底重水合上游状态） */
  async function handleReloadConfig() {
    const controller = controllerRef.current
    if (!controller) return
    const latest = await controller.reloadFromServer()
    if (latest) {
      window.location.reload()
    }
  }

  /** 退出登录：先尽量 flush，再通知后端吊销会话并清空内存与全局挂钩后刷新页面 */
  async function handleLogout() {
    const controller = controllerRef.current
    if (controller) {
      await controller.flush({ keepalive: true })
    }
    try {
      await logoutSession()
    } catch {
      // 忽略网络抖动，前端仍彻底清理本地登录态
    }
    controller?.dispose()
    controllerRef.current = null
    setDbNameSuffix(null)
    window.location.reload()
  }

  /** 会话过期后清理内存并返回干净登录态 */
  function handleSessionExpiredConfirm() {
    controllerRef.current?.dispose()
    controllerRef.current = null
    setDbNameSuffix(null)
    window.location.reload()
  }

  if (phase.kind === 'checking' || phase.kind === 'loading_app') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 text-xs text-gray-500 dark:bg-gray-950 dark:text-gray-400">
        {phase.kind === 'checking' ? tCustom(locale, 'loadingSession') : tCustom(locale, 'loadingApp')}
      </div>
    )
  }

  if (phase.kind === 'login') {
    return (
      <LoginView
        locale={locale}
        initialized={phase.initialized}
        onSuccess={(user) => void prepareAuthenticatedUser(user)}
      />
    )
  }

  if (phase.kind === 'config_error') {
    return (
      <div className="min-h-screen flex items-center justify-center px-4 bg-gray-50 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
        <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 shadow-sm dark:border-red-900/60 dark:bg-gray-900">
          <h2 className="text-base font-semibold text-red-700 dark:text-red-300">
            {phase.isSyntaxError ? tCustom(locale, 'syntaxErrorTitle') : tCustom(locale, 'loadConfigFailed')}
          </h2>
          {phase.isSyntaxError && (
            <p className="mt-2 text-xs leading-relaxed text-gray-600 dark:text-gray-300">
              {tCustom(locale, 'syntaxErrorDesc')}
            </p>
          )}
          <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-gray-100 p-3 text-[11px] text-red-700 dark:bg-gray-950 dark:text-red-300">
            {phase.message}
          </pre>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="rounded-lg border border-gray-300 px-3.5 py-2 text-xs dark:border-gray-700"
            >
              {tCustom(locale, 'logout')}
            </button>
            <button
              type="button"
              onClick={() => void prepareAuthenticatedUser(phase.user)}
              className="rounded-lg bg-gray-900 px-3.5 py-2 text-xs font-medium text-white dark:bg-gray-100 dark:text-gray-900"
            >
              {tCustom(locale, 'retry')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (phase.kind === 'migration') {
    return (
      <MigrationModal
        locale={locale}
        profileCount={phase.profileCount}
        legacyDb={phase.legacyDb}
        migrating={migrating}
        error={migrationError}
        onConfirm={() => void handleConfirmMigration()}
        onSkip={() => void handleSkipMigration()}
      />
    )
  }

  const AppComponent = phase.AppComponent
  return (
    <>
      <AppComponent />
      <UserFloatingMenu
        locale={locale}
        user={phase.user}
        snapshot={syncSnapshot}
        onReloadConfig={handleReloadConfig}
        onRetrySave={async () => {
          await controllerRef.current?.flush()
        }}
        onForceOverwrite={async () => {
          await controllerRef.current?.forceOverwriteServer()
        }}
        onLogout={handleLogout}
        onSessionExpiredConfirm={handleSessionExpiredConfirm}
      />
    </>
  )
}
