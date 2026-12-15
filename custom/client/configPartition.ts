/**
 * 负责将上游 Zustand 持久化包精确切分为两层：
 * 1. 纯配置子集（写入服务端用户 JSON 文件，并仅驻留前端内存，不落盘 localStorage）
 * 2. 本机瞬态状态（按用户隔离写入浏览器 localStorage，不含 API Key 等敏感信息）
 */

/** 上游原版 Zustand 使用的 localStorage 主键 */
export const UPSTREAM_PERSIST_KEY = 'gpt-image-playground'
/** 上游当前 Zustand persist 版本号 */
export const UPSTREAM_PERSIST_VERSION = 3

/**
 * 归属服务端用户配置档案（JSON）的纯配置字段集合。
 * 这些字段均与具体某台浏览器的 IndexedDB 记录无关，可安全跨端同步且便于手工编辑。
 */
export const SERVER_CONFIG_KEYS = new Set<string>([
  'settings',
  'params',
  'syncConfig',
  'previousPresetConfig',
  'dismissedPresetProfileIds',
  'dismissedPresetProviderIds',
  'dismissedCodexCliPrompts',
])

/** 简单的普通对象判断 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 构造按登录用户隔离的本机瞬态状态键名，避免同浏览器切换用户串草稿 */
export function getLocalTransientKey(userId: string): string {
  return `${UPSTREAM_PERSIST_KEY}:local:${userId}`
}

/**
 * 将 Zustand 传入的持久化 JSON 字符串拆分为服务端纯配置与本机瞬态状态两份对象。
 */
export function splitPersistedEnvelope(rawJson: string): {
  version: number
  serverConfig: Record<string, unknown>
  localTransient: Record<string, unknown>
} | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.state)) return null

  const version = typeof parsed.version === 'number' ? parsed.version : UPSTREAM_PERSIST_VERSION
  const serverConfig: Record<string, unknown> = {}
  const localTransient: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(parsed.state)) {
    if (SERVER_CONFIG_KEYS.has(key)) {
      serverConfig[key] = value
    } else {
      localTransient[key] = value
    }
  }

  return { version, serverConfig, localTransient }
}

/**
 * 将服务端纯配置与本机瞬态状态重新合并为上游 Zustand persist 期望的序列化字符串。
 * 两者均为空时返回 null，让上游 store 使用干净的默认初始状态。
 */
export function mergePersistedEnvelope(
  serverConfig: Record<string, unknown> | null,
  localTransient: Record<string, unknown> | null,
  version = UPSTREAM_PERSIST_VERSION,
): string | null {
  const mergedState: Record<string, unknown> = {}

  // 先写入本机瞬态状态（显式剔除任何意外混入的服务端配置键，防止污染）
  if (localTransient) {
    for (const [key, value] of Object.entries(localTransient)) {
      if (!SERVER_CONFIG_KEYS.has(key)) {
        mergedState[key] = value
      }
    }
  }

  // 再以服务端纯配置为准覆盖
  if (serverConfig) {
    for (const [key, value] of Object.entries(serverConfig)) {
      if (SERVER_CONFIG_KEYS.has(key)) {
        mergedState[key] = value
      }
    }
  }

  if (Object.keys(mergedState).length === 0) return null
  return JSON.stringify({ state: mergedState, version })
}

/** 从浏览器读取指定用户的本机瞬态状态（永不包含敏感配置） */
export function readLocalTransientState(userId: string): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(getLocalTransientKey(userId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 将指定用户的本机瞬态状态写入浏览器 localStorage（强制过滤掉全部服务端敏感配置键） */
export function writeLocalTransientState(userId: string, transient: Record<string, unknown>): void {
  if (typeof window === 'undefined') return
  const safeCopy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(transient)) {
    if (!SERVER_CONFIG_KEYS.has(key)) {
      safeCopy[key] = value
    }
  }
  try {
    window.localStorage.setItem(getLocalTransientKey(userId), JSON.stringify(safeCopy))
  } catch (err) {
    console.warn('[custom-storage] 写入本机瞬态状态失败：', err)
  }
}

/**
 * 探测上游原版 localStorage['gpt-image-playground'] 中是否存在老用户的旧配置，
 * 供首次登录且服务端 JSON 为空时弹出一次性迁移确认框。
 */
export function extractLegacyLocalServerConfig(): {
  serverConfig: Record<string, unknown>
  profileCount: number
  hasApiKey: boolean
} | null {
  if (typeof window === 'undefined') return null
  const raw = window.localStorage.getItem(UPSTREAM_PERSIST_KEY)
  if (!raw) return null

  const split = splitPersistedEnvelope(raw)
  if (!split || Object.keys(split.serverConfig).length === 0) return null

  const settings = isPlainObject(split.serverConfig.settings) ? split.serverConfig.settings : null
  const profiles = settings && Array.isArray(settings.profiles) ? settings.profiles : []
  const hasApiKey =
    (typeof settings?.apiKey === 'string' && settings.apiKey.trim().length > 0) ||
    profiles.some((p) => isPlainObject(p) && typeof p.apiKey === 'string' && p.apiKey.trim().length > 0)

  return {
    serverConfig: split.serverConfig,
    profileCount: profiles.length,
    hasApiKey,
  }
}

/**
 * 老用户确认迁移后，清理原版 localStorage['gpt-image-playground'] 中的明文敏感配置，
 * 彻底杜绝 API Key 继续残留在浏览器缓存中。
 */
export function clearLegacyLocalConfig(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(UPSTREAM_PERSIST_KEY)
  } catch (err) {
    console.warn('[custom-storage] 清理浏览器旧版缓存失败：', err)
  }
}

/**
 * 将服务端配置中的主题色与语言模式同步到浏览器首屏防闪烁缓存键，
 * 并即时更新文档根节点深浅色类名，让登录过渡和下次刷新无缝一致。
 */
export function syncPreloadHintsFromConfig(serverConfig: Record<string, unknown> | null): void {
  if (typeof window === 'undefined' || !serverConfig) return
  const settings = isPlainObject(serverConfig.settings) ? serverConfig.settings : null
  if (!settings) return

  const colorMode = settings.colorMode
  if (colorMode === 'light' || colorMode === 'dark' || colorMode === 'system') {
    try {
      window.localStorage.setItem('color-mode', colorMode)
    } catch {
      // 忽略隐私模式下写入限制
    }
    const prefersDark =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches
    const shouldBeDark = colorMode === 'dark' || (colorMode === 'system' && prefersDark)
    document.documentElement.classList.toggle('dark', shouldBeDark)
  }

  const language = settings.language
  if (language === 'system' || language === 'zh-CN' || language === 'en') {
    try {
      window.localStorage.setItem('playground-language', language)
    } catch {
      // 忽略隐私模式下写入限制
    }
  }
}
