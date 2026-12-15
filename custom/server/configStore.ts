import { createHash } from 'node:crypto'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { ensurePrivateDir, JsonSyntaxError, KeyedMutex, readJsonFile, writeJsonFileAtomic } from './atomicFile'
import { normalizeUsername } from './password'
import { type ReadUserConfigResult, type UserConfigFile, type WriteUserConfigInput, type WriteUserConfigResult } from './types'

/** 判断值是否为普通键值对象，拒绝数组或原始类型污染配置结构 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 计算配置档案内容的稳定 SHA-256 哈希作为乐观锁配置版本（Config Revision）。
 * 基于原始磁盘文件内容计算，这样运维手工修改 JSON 中任何字段都会立即改变版本号。
 */
function computeRevision(rawContent: string): string {
  return createHash('sha256').update(rawContent, 'utf-8').digest('hex').slice(0, 24)
}

/**
 * 解析并兼容用户配置档案 JSON：
 * - 标准包装格式：{ schemaVersion: 1, updatedAt, data: { settings, ... } }
 * - 兼容运维直接把纯配置对象写在顶层（如直接手写 { settings: {...} }）
 */
function extractConfigPayload(parsed: unknown, filePath: string): { data: Record<string, unknown>; updatedAt: string | null } {
  if (!isPlainObject(parsed)) {
    throw new JsonSyntaxError(filePath, '顶层内容必须是 JSON 对象')
  }

  // 标准包装格式：显式包含对象类型的 data 字段
  if ('data' in parsed && isPlainObject(parsed.data)) {
    const updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null
    return { data: parsed.data, updatedAt }
  }

  // 兼容运维手工编写简化版 JSON（直接包含 settings / params / syncConfig）
  if ('settings' in parsed || 'params' in parsed || 'syncConfig' in parsed) {
    return { data: parsed, updatedAt: null }
  }

  // 空对象视为合法但无配置的空档案
  if (Object.keys(parsed).length === 0) {
    return { data: {}, updatedAt: null }
  }

  throw new JsonSyntaxError(filePath, '缺少合法的 data 或 settings 配置对象')
}

/**
 * 服务端用户配置档案（data/configs/<username>.json）存储管理。
 * 提供原子写入、配置版本乐观锁、手工编辑语法错误保护以及删除用户时的自动归档备份。
 */
export class UserConfigStore {
  private readonly configsDir: string
  private readonly archivedDir: string
  private readonly mutex = new KeyedMutex()

  constructor(dataDir: string) {
    this.configsDir = join(dataDir, 'configs')
    this.archivedDir = join(dataDir, 'archived')
  }

  /** 根据规范化用户名定位配置文件路径，强制二次校验防止路径穿越 */
  getConfigPath(username: string): string {
    const safe = normalizeUsername(username)
    if (!safe) {
      throw new Error(`非法的用户名：${username}`)
    }
    return join(this.configsDir, `${safe}.json`)
  }

  /**
   * 读取指定用户的配置档案及当前配置版本。
   * 文件语法损坏时抛出 JsonSyntaxError，调用方应向用户报错并禁止覆盖。
   */
  async read(username: string): Promise<ReadUserConfigResult> {
    const filePath = this.getConfigPath(username)
    const loaded = await readJsonFile<unknown>(filePath)
    if (!loaded) {
      return { exists: false, data: null, revision: null, updatedAt: null }
    }

    const extracted = extractConfigPayload(loaded.parsed, filePath)
    return {
      exists: true,
      data: extracted.data,
      revision: computeRevision(loaded.raw),
      updatedAt: extracted.updatedAt,
    }
  }

  /**
   * 保存指定用户的配置档案，默认强制执行乐观锁配置版本校验：
   * - 若磁盘文件已被外部手工编辑或其他终端更新（revision !== baseRevision），返回 conflict
   * - 若磁盘文件被手工改坏语法且未指定 force，返回 syntax_error 保护原文件不被覆盖
   */
  async write(username: string, input: WriteUserConfigInput): Promise<WriteUserConfigResult> {
    const safe = normalizeUsername(username)
    if (!safe) {
      throw new Error(`非法的用户名：${username}`)
    }
    if (!isPlainObject(input.data)) {
      throw new Error('配置数据必须是 JSON 对象')
    }

    return this.mutex.run(safe, async () => {
      const filePath = this.getConfigPath(safe)

      // 写入前读取最新磁盘状态，用于乐观锁比对与语法损坏保护
      if (!input.force) {
        let current: ReadUserConfigResult
        try {
          current = await this.read(safe)
        } catch (err) {
          if (err instanceof JsonSyntaxError) {
            return { ok: false, reason: 'syntax_error', message: err.message }
          }
          throw err
        }

        // 版本不一致（包括服务端原本为空但被外部新建，或原内容已被更新），阻止静默覆盖
        if (current.revision !== input.baseRevision) {
          return { ok: false, reason: 'conflict', current }
        }
      }

      const updatedAt = new Date().toISOString()
      const filePayload: UserConfigFile = {
        schemaVersion: 1,
        updatedAt,
        data: input.data,
      }
      const writtenRaw = await writeJsonFileAtomic(filePath, filePayload)
      return {
        ok: true,
        revision: computeRevision(writtenRaw),
        updatedAt,
      }
    })
  }

  /**
   * 删除用户时将配置文件原子归档到 data/archived/<username>-<timestamp>.json，
   * 避免误删导致用户的 API Key 配置永久丢失。
   * 返回归档后的路径；若用户原本无配置文件则返回 null。
   */
  async archive(username: string): Promise<string | null> {
    const safe = normalizeUsername(username)
    if (!safe) return null

    return this.mutex.run(safe, async () => {
      const sourcePath = this.getConfigPath(safe)
      await ensurePrivateDir(this.archivedDir)

      // 使用紧凑时间戳避免 Windows 文件名不支持冒号的问题
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const targetPath = join(this.archivedDir, `${safe}-${stamp}.json`)

      try {
        await rename(sourcePath, targetPath)
        return targetPath
      } catch (err) {
        const nodeErr = err as NodeJS.ErrnoException
        if (nodeErr.code === 'ENOENT') return null
        throw err
      }
    })
  }
}
