import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { JsonSyntaxError, KeyedMutex, readJsonFile, writeJsonFileAtomic } from './atomicFile'
import { type SessionRecord, type SessionStoreFile } from './types'

/** 默认会话有效期：7 天 */
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** 滑动续期节流间隔：仅在剩余有效期减少超过 10 分钟后才触发磁盘刷写，避免高频刷盘 */
const RENEW_PERSIST_INTERVAL_MS = 10 * 60 * 1000

/**
 * 服务端会话存储（内存索引 + data/sessions.json 持久化）。
 * 支持滑动续期、单会话吊销以及按用户全量吊销（改密/停用/删除时立即失效）。
 */
export class SessionStore {
  private readonly filePath: string
  private readonly ttlMs: number
  private readonly mutex = new KeyedMutex()
  private readonly sessions = new Map<string, SessionRecord>()
  private loaded = false

  constructor(dataDir: string, ttlDays = 7) {
    this.filePath = join(dataDir, 'sessions.json')
    const validDays = Number.isFinite(ttlDays) && ttlDays > 0 ? ttlDays : 7
    this.ttlMs = Math.round(validDays * 24 * 60 * 60 * 1000) || DEFAULT_TTL_MS
  }

  /** 返回当前配置的会话有效期（毫秒） */
  getTtlMs(): number {
    return this.ttlMs
  }

  /** 首次使用时从磁盘恢复尚未过期的会话；若会话文件损坏则安全重建为空集合 */
  private async ensureLoaded(now = Date.now()): Promise<void> {
    if (this.loaded) return
    this.loaded = true

    try {
      const result = await readJsonFile<SessionStoreFile>(this.filePath)
      if (!result || !Array.isArray(result.parsed.sessions)) return
      for (const item of result.parsed.sessions) {
        if (
          item &&
          typeof item.token === 'string' &&
          typeof item.userId === 'string' &&
          typeof item.expiresAt === 'number' &&
          item.expiresAt > now
        ) {
          this.sessions.set(item.token, item)
        }
      }
    } catch (err) {
      // 会话文件只包含临时登录令牌，若因意外损坏可安全重建（用户重新登录即可）
      if (err instanceof JsonSyntaxError) {
        console.warn('会话文件语法损坏，已重置为空会话表：', err.message)
        return
      }
      throw err
    }
  }

  /** 清理所有已过期会话并将有效会话原子持久化到磁盘 */
  private async persist(now = Date.now()): Promise<void> {
    const active: SessionRecord[] = []
    for (const [token, record] of this.sessions.entries()) {
      if (record.expiresAt <= now) {
        this.sessions.delete(token)
      } else {
        active.push(record)
      }
    }
    const payload: SessionStoreFile = {
      schemaVersion: 1,
      sessions: active,
    }
    await writeJsonFileAtomic(this.filePath, payload)
  }

  /** 为指定用户签发新的高熵会话令牌并落盘 */
  async create(userId: string, now = Date.now()): Promise<SessionRecord> {
    return this.mutex.run('sessions', async () => {
      await this.ensureLoaded(now)
      const record: SessionRecord = {
        token: randomBytes(32).toString('base64url'),
        userId,
        createdAt: now,
        expiresAt: now + this.ttlMs,
      }
      this.sessions.set(record.token, record)
      await this.persist(now)
      return record
    })
  }

  /**
   * 校验会话令牌是否有效；若有效则执行滑动续期。
   * 返回 { record, renewed }，其中 renewed 表示应同步刷新客户端 Cookie Max-Age。
   */
  async verify(token: string, now = Date.now()): Promise<{ record: SessionRecord; renewed: boolean } | null> {
    if (!token) return null
    await this.ensureLoaded(now)

    const existing = this.sessions.get(token)
    if (!existing) return null

    if (existing.expiresAt <= now) {
      await this.revoke(token)
      return null
    }

    // 距离满额过期时间已消耗超过节流阈值时才执行滑动续期并落盘
    const nextExpiresAt = now + this.ttlMs
    if (nextExpiresAt - existing.expiresAt >= RENEW_PERSIST_INTERVAL_MS) {
      return this.mutex.run('sessions', async () => {
        const latest = this.sessions.get(token)
        if (!latest || latest.expiresAt <= now) return null
        latest.expiresAt = nextExpiresAt
        await this.persist(now)
        return { record: latest, renewed: true }
      })
    }

    return { record: existing, renewed: false }
  }

  /** 吊销单个会话令牌（用于退出登录） */
  async revoke(token: string): Promise<void> {
    if (!token) return
    await this.mutex.run('sessions', async () => {
      await this.ensureLoaded()
      if (!this.sessions.delete(token)) return
      await this.persist()
    })
  }

  /** 吊销指定用户的全部会话（用于改密、重置密码、停用或删除用户） */
  async revokeAllForUser(userId: string): Promise<number> {
    return this.mutex.run('sessions', async () => {
      await this.ensureLoaded()
      let removed = 0
      for (const [token, record] of this.sessions.entries()) {
        if (record.userId === userId) {
          this.sessions.delete(token)
          removed += 1
        }
      }
      if (removed > 0) {
        await this.persist()
      }
      return removed
    })
  }
}
