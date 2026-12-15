import { CustomApiError, fetchRemoteConfig, saveRemoteConfig } from './api'
import {
  mergePersistedEnvelope,
  readLocalTransientState,
  splitPersistedEnvelope,
  syncPreloadHintsFromConfig,
  UPSTREAM_PERSIST_KEY,
  writeLocalTransientState,
} from './configPartition'
import { type ConfigSyncStatus, type RemoteConfigResponse, type RemoteStorageSnapshot } from './types'

/** 与 src/store/state.ts 约定的全局槽键名（可在 store 模块加载前完成挂载） */
const CUSTOM_WEB_STORAGE_GLOBAL_KEY = '__gptImageCustomWebStorage'

/** 自动防抖保存延迟（毫秒），合并短时间内的连续配置变更 */
const SAVE_DEBOUNCE_MS = 400

interface WebPersistStorageAdapter {
  getItem: (name: string) => string | null
  setItem: (name: string, value: string) => void
  removeItem: (name: string) => void
}

/**
 * 面向自托管多用户模式的内存 + 服务端 JSON 存储控制器：
 * - 实现上游 Zustand 期望的同步 StateStorage 接口
 * - 纯配置子集仅驻留内存并防抖写回服务端 JSON（绝不写入浏览器 localStorage）
 * - 本机瞬态状态按用户 ID 写入隔离的 localStorage 键
 * - 内置乐观锁版本校验、冲突状态通知、语法损坏拦截与页面卸载前 flush
 */
export class CustomRemoteStorageController {
  private readonly userId: string
  private serverConfig: Record<string, unknown> | null
  private revision: string | null
  private updatedAt: string | null
  private lastSavedSerialized: string
  private pendingConfig: Record<string, unknown> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private inflightPromise: Promise<void> | null = null
  private status: ConfigSyncStatus = 'idle'
  private errorMessage: string | null = null
  private conflictRemote: RemoteConfigResponse | null = null
  private disposed = false
  private readonly listeners = new Set<(snapshot: RemoteStorageSnapshot) => void>()

  constructor(userId: string, initial: RemoteConfigResponse) {
    this.userId = userId
    this.serverConfig = initial.data ? { ...initial.data } : null
    this.revision = initial.revision
    this.updatedAt = initial.updatedAt
    this.lastSavedSerialized = initial.data ? JSON.stringify(initial.data) : ''
    this.status = initial.exists ? 'saved' : 'idle'
    syncPreloadHintsFromConfig(this.serverConfig)
  }

  /** 返回当前同步状态快照 */
  getSnapshot(): RemoteStorageSnapshot {
    return {
      status: this.status,
      revision: this.revision,
      updatedAt: this.updatedAt,
      errorMessage: this.errorMessage,
      conflictRemote: this.conflictRemote,
    }
  }

  /** 订阅同步状态变化（用于驱动悬浮胶囊状态点与冲突弹窗） */
  subscribe(listener: (snapshot: RemoteStorageSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }

  private setStatus(
    status: ConfigSyncStatus,
    extra: { errorMessage?: string | null; conflictRemote?: RemoteConfigResponse | null } = {},
  ): void {
    this.status = status
    if ('errorMessage' in extra) this.errorMessage = extra.errorMessage ?? null
    if ('conflictRemote' in extra) this.conflictRemote = extra.conflictRemote ?? null
    this.emit()
  }

  /** 构建注入到上游 store 的同步 StateStorage 适配器 */
  createAdapter(): WebPersistStorageAdapter {
    return {
      getItem: (name: string): string | null => {
        if (name !== UPSTREAM_PERSIST_KEY) {
          return typeof window === 'undefined' ? null : window.localStorage.getItem(name)
        }
        const localTransient = readLocalTransientState(this.userId)
        return mergePersistedEnvelope(this.serverConfig, localTransient)
      },

      setItem: (name: string, value: string): void => {
        if (this.disposed) return
        if (name !== UPSTREAM_PERSIST_KEY) {
          if (typeof window !== 'undefined') window.localStorage.setItem(name, value)
          return
        }

        const split = splitPersistedEnvelope(value)
        if (!split) return

        // 1. 本机瞬态状态立即写入按用户隔离的本地 localStorage（绝不含敏感配置）
        writeLocalTransientState(this.userId, split.localTransient)

        // 2. 纯配置子集仅驻留内存，并同步首屏主题色/语言轻缓存
        this.serverConfig = split.serverConfig
        syncPreloadHintsFromConfig(split.serverConfig)

        const serialized = JSON.stringify(split.serverConfig)
        // 纯配置内容未发生实质变化时（例如仅输入草稿变化），跳过服务端写回
        if (serialized === this.lastSavedSerialized) return

        this.pendingConfig = split.serverConfig
        // 已处于冲突、语法损坏或登录失效状态时暂停自动写回，等待用户显式处理
        if (this.status === 'conflict' || this.status === 'syntax_error' || this.status === 'unauthorized') {
          return
        }

        this.scheduleSave()
      },

      removeItem: (name: string): void => {
        if (name !== UPSTREAM_PERSIST_KEY) {
          if (typeof window !== 'undefined') window.localStorage.removeItem(name)
          return
        }
        this.serverConfig = null
        this.pendingConfig = null
      },
    }
  }

  /** 将当前适配器挂载到上游全局槽（必须在动态 import App 之前调用） */
  installGlobalHook(): void {
    const holder = globalThis as Record<string, unknown>
    holder[CUSTOM_WEB_STORAGE_GLOBAL_KEY] = this.createAdapter()
  }

  /** 卸载全局槽并清空内存中的敏感配置，用于登出或切换用户 */
  dispose(): void {
    this.disposed = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.serverConfig = null
    this.pendingConfig = null
    this.conflictRemote = null
    const holder = globalThis as Record<string, unknown>
    delete holder[CUSTOM_WEB_STORAGE_GLOBAL_KEY]
  }

  /** 安排防抖异步写回服务端 */
  private scheduleSave(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.setStatus('saving', { errorMessage: null })
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.flush()
    }, SAVE_DEBOUNCE_MS)
  }

  /** 立即将待落盘的配置变更同步到服务端 JSON */
  async flush(options: { force?: boolean; keepalive?: boolean } = {}): Promise<boolean> {
    if (this.disposed) return false
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }

    if (this.inflightPromise && !options.force) {
      await this.inflightPromise
      if (!this.pendingConfig) return true
    }

    const toSave = this.pendingConfig ?? (options.force ? this.serverConfig : null)
    if (!toSave) return true

    const serialized = JSON.stringify(toSave)
    if (!options.force && serialized === this.lastSavedSerialized) {
      this.pendingConfig = null
      this.setStatus('saved', { errorMessage: null, conflictRemote: null })
      return true
    }

    this.pendingConfig = null
    this.setStatus('saving', { errorMessage: null })

    let succeeded = false
    const run = (async () => {
      try {
        const res = await saveRemoteConfig(toSave, this.revision, {
          force: options.force,
          keepalive: options.keepalive,
        })
        if (this.disposed) return
        this.revision = res.revision
        this.updatedAt = res.updatedAt
        this.lastSavedSerialized = serialized
        succeeded = true
        this.setStatus('saved', { errorMessage: null, conflictRemote: null })

        // 若请求期间又有新的配置修改，自动继续下一轮同步
        if (this.pendingConfig && !options.keepalive) {
          this.scheduleSave()
        }
      } catch (err) {
        if (this.disposed) return
        // 保存失败时把未落盘的配置放回 pending，方便重试或强制覆盖
        if (!this.pendingConfig) this.pendingConfig = toSave

        if (err instanceof CustomApiError) {
          if (err.status === 401) {
            this.setStatus('unauthorized', { errorMessage: err.message })
            return
          }
          if (err.status === 409) {
            const current = err.payload.current as RemoteConfigResponse | undefined
            this.setStatus('conflict', {
              errorMessage: err.message,
              conflictRemote: current ?? null,
            })
            return
          }
          if (err.status === 422 && err.code === 'CONFIG_SYNTAX_ERROR') {
            this.setStatus('syntax_error', { errorMessage: err.message })
            return
          }
          this.setStatus('error', { errorMessage: err.message })
          return
        }
        this.setStatus('error', {
          errorMessage: err instanceof Error ? err.message : '配置保存失败，请检查网络连接',
        })
      } finally {
        this.inflightPromise = null
      }
    })()

    this.inflightPromise = run
    await run
    return succeeded
  }

  /** 使用当前页面内存配置强制覆盖服务端 JSON（用于冲突弹窗中选择“强制覆盖”） */
  async forceOverwriteServer(): Promise<boolean> {
    if (!this.serverConfig) return false
    this.pendingConfig = this.serverConfig
    return this.flush({ force: true })
  }

  /** 从服务端重新拉取最新 JSON 配置，替换内存缓存并更新版本号 */
  async reloadFromServer(): Promise<RemoteConfigResponse | null> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    try {
      const latest = await fetchRemoteConfig()
      if (this.disposed) return null
      this.serverConfig = latest.data ? { ...latest.data } : null
      this.revision = latest.revision
      this.updatedAt = latest.updatedAt
      this.lastSavedSerialized = latest.data ? JSON.stringify(latest.data) : ''
      this.pendingConfig = null
      syncPreloadHintsFromConfig(this.serverConfig)
      this.setStatus(latest.exists ? 'saved' : 'idle', { errorMessage: null, conflictRemote: null })
      return latest
    } catch (err) {
      if (err instanceof CustomApiError) {
        if (err.status === 401) {
          this.setStatus('unauthorized', { errorMessage: err.message })
          return null
        }
        if (err.status === 422 && err.code === 'CONFIG_SYNTAX_ERROR') {
          this.setStatus('syntax_error', { errorMessage: err.message })
          return null
        }
        this.setStatus('error', { errorMessage: err.message })
        return null
      }
      this.setStatus('error', {
        errorMessage: err instanceof Error ? err.message : '重新加载配置失败',
      })
      return null
    }
  }
}

/** 供页面关闭或切换后台时绑定自动 flush 兜底 */
export function bindUnloadFlush(controller: CustomRemoteStorageController): () => void {
  if (typeof window === 'undefined') return () => {}

  const flushQuietly = () => {
    void controller.flush({ keepalive: true })
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') flushQuietly()
  }

  window.addEventListener('pagehide', flushQuietly)
  document.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    window.removeEventListener('pagehide', flushQuietly)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
