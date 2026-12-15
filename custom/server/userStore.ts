import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { JsonSyntaxError, KeyedMutex, readJsonFile, writeJsonFileAtomic } from './atomicFile'
import { hashPassword, normalizeUsername, validatePassword, verifyPassword } from './password'
import { type PublicUser, type UserRecord, type UserRegistryFile, type UserRole } from './types'

/** 用户清单操作中的业务错误，携带明确 HTTP 状态码便于接口层映射 */
export class UserStoreError extends Error {
  readonly statusCode: number
  readonly code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.name = 'UserStoreError'
    this.statusCode = statusCode
    this.code = code
  }
}

/** 将内部用户记录转换为不含密码哈希的脱敏视图 */
export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    enabled: user.enabled,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }
}

/**
 * 服务端受控用户清单（data/users.json）管理服务。
 * 保证所有用户增删改查串行安全落盘，并强制保护最后一个启用状态的管理员不被移除或停用。
 */
export class UserStore {
  private readonly filePath: string
  private readonly mutex = new KeyedMutex()

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'users.json')
  }

  /** 获取用户清单文件完整路径 */
  getRegistryPath(): string {
    return this.filePath
  }

  /** 读取当前磁盘中的用户清单（文件不存在返回空列表，语法损坏直接抛出） */
  private async readRegistry(): Promise<UserRegistryFile> {
    const loaded = await readJsonFile<UserRegistryFile>(this.filePath)
    if (!loaded) {
      return { schemaVersion: 1, users: [] }
    }
    if (!loaded.parsed || !Array.isArray(loaded.parsed.users)) {
      throw new JsonSyntaxError(this.filePath, '缺少合法的 users 数组')
    }
    return loaded.parsed
  }

  /** 原子写入更新后的用户清单 */
  private async writeRegistry(registry: UserRegistryFile): Promise<void> {
    await writeJsonFileAtomic(this.filePath, registry)
  }

  /** 统计当前仍处于启用状态的管理员数量，用于保护系统不被锁死 */
  private countEnabledAdmins(users: UserRecord[], excludeUserId?: string): number {
    return users.filter((u) => u.role === 'admin' && u.enabled && u.id !== excludeUserId).length
  }

  /** 列出全部用户（脱敏，按创建时间正序） */
  async listUsers(): Promise<PublicUser[]> {
    const registry = await this.readRegistry()
    return registry.users.map(toPublicUser)
  }

  /** 检查系统是否已至少初始化过一名用户 */
  async isInitialized(): Promise<boolean> {
    const registry = await this.readRegistry()
    return registry.users.length > 0
  }

  /** 按不可变 ID 查找内部用户记录 */
  async findById(id: string): Promise<UserRecord | null> {
    const registry = await this.readRegistry()
    return registry.users.find((u) => u.id === id) ?? null
  }

  /** 按规范化用户名查找内部用户记录 */
  async findByUsername(rawUsername: string): Promise<UserRecord | null> {
    const username = normalizeUsername(rawUsername)
    if (!username) return null
    const registry = await this.readRegistry()
    return registry.users.find((u) => u.username === username) ?? null
  }

  /**
   * 首次启动初始化默认管理员：仅当用户清单完全为空时生效，避免重启覆盖已有用户。
   * 返回新创建的管理员；若已存在任何用户则返回 null。
   */
  async ensureInitialAdmin(rawUsername: string, password: string): Promise<PublicUser | null> {
    return this.mutex.run('users', async () => {
      const registry = await this.readRegistry()
      if (registry.users.length > 0) return null

      const username = normalizeUsername(rawUsername)
      if (!username) {
        throw new UserStoreError(400, 'INVALID_USERNAME', '初始管理员用户名不合法（需为 2~32 位字母、数字、下划线或短横线，且以字母或数字开头）')
      }
      const passwordErr = validatePassword(password)
      if (passwordErr) {
        throw new UserStoreError(400, 'INVALID_PASSWORD', passwordErr)
      }

      const now = new Date().toISOString()
      const admin: UserRecord = {
        id: randomUUID(),
        username,
        role: 'admin',
        enabled: true,
        passwordHash: await hashPassword(password),
        createdAt: now,
        updatedAt: now,
      }
      registry.users.push(admin)
      await this.writeRegistry(registry)
      return toPublicUser(admin)
    })
  }

  /** 校验用户名与密码凭据，返回完整用户记录（由调用方检查 enabled 与签发会话） */
  async authenticate(rawUsername: string, password: string): Promise<UserRecord | null> {
    if (typeof rawUsername !== 'string' || typeof password !== 'string') return null
    const user = await this.findByUsername(rawUsername)
    if (!user) return null
    const matched = await verifyPassword(password, user.passwordHash)
    return matched ? user : null
  }

  /** 管理员新增用户 */
  async createUser(input: { username: string; password: string; role?: UserRole; enabled?: boolean }): Promise<PublicUser> {
    return this.mutex.run('users', async () => {
      const username = normalizeUsername(input.username)
      if (!username) {
        throw new UserStoreError(400, 'INVALID_USERNAME', '用户名需为 2~32 位，以字母或数字开头，仅支持字母、数字、下划线和短横线')
      }
      const passwordErr = validatePassword(input.password)
      if (passwordErr) {
        throw new UserStoreError(400, 'INVALID_PASSWORD', passwordErr)
      }
      const role: UserRole = input.role === 'admin' ? 'admin' : 'user'
      const enabled = input.enabled !== false

      const registry = await this.readRegistry()
      if (registry.users.some((u) => u.username === username)) {
        throw new UserStoreError(409, 'USERNAME_EXISTS', `用户名“${username}”已存在`)
      }

      const now = new Date().toISOString()
      const record: UserRecord = {
        id: randomUUID(),
        username,
        role,
        enabled,
        passwordHash: await hashPassword(input.password),
        createdAt: now,
        updatedAt: now,
      }
      registry.users.push(record)
      await this.writeRegistry(registry)
      return toPublicUser(record)
    })
  }

  /** 管理员更新用户状态、角色或重置密码 */
  async updateUser(
    id: string,
    patch: { role?: UserRole; enabled?: boolean; password?: string },
  ): Promise<{ user: PublicUser; shouldRevokeSessions: boolean }> {
    return this.mutex.run('users', async () => {
      const registry = await this.readRegistry()
      const target = registry.users.find((u) => u.id === id)
      if (!target) {
        throw new UserStoreError(404, 'USER_NOT_FOUND', '目标用户不存在')
      }

      const nextRole: UserRole = patch.role === 'admin' || patch.role === 'user' ? patch.role : target.role
      const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : target.enabled

      // 若原用户是启用状态的管理员，且修改后会失去启用管理员身份，必须确保仍有其他启用管理员存在
      const wasActiveAdmin = target.role === 'admin' && target.enabled
      const willBeActiveAdmin = nextRole === 'admin' && nextEnabled
      if (wasActiveAdmin && !willBeActiveAdmin && this.countEnabledAdmins(registry.users, target.id) === 0) {
        throw new UserStoreError(400, 'LAST_ADMIN_PROTECTED', '至少需要保留一名启用状态的管理员')
      }

      let passwordChanged = false
      if (typeof patch.password === 'string' && patch.password.length > 0) {
        const passwordErr = validatePassword(patch.password)
        if (passwordErr) {
          throw new UserStoreError(400, 'INVALID_PASSWORD', passwordErr)
        }
        target.passwordHash = await hashPassword(patch.password)
        passwordChanged = true
      }

      const disabledNow = target.enabled && !nextEnabled
      target.role = nextRole
      target.enabled = nextEnabled
      target.updatedAt = new Date().toISOString()
      await this.writeRegistry(registry)

      return {
        user: toPublicUser(target),
        // 停用用户或重置密码时必须立即吊销其全部会话
        shouldRevokeSessions: disabledNow || passwordChanged,
      }
    })
  }

  /** 当前用户修改自身密码（必须先验证旧密码） */
  async changeOwnPassword(userId: string, currentPassword: string, newPassword: string): Promise<PublicUser> {
    return this.mutex.run('users', async () => {
      const registry = await this.readRegistry()
      const target = registry.users.find((u) => u.id === userId)
      if (!target) {
        throw new UserStoreError(404, 'USER_NOT_FOUND', '当前用户不存在')
      }

      const matched = await verifyPassword(currentPassword, target.passwordHash)
      if (!matched) {
        throw new UserStoreError(400, 'WRONG_CURRENT_PASSWORD', '当前密码不正确')
      }

      const passwordErr = validatePassword(newPassword)
      if (passwordErr) {
        throw new UserStoreError(400, 'INVALID_PASSWORD', passwordErr)
      }

      target.passwordHash = await hashPassword(newPassword)
      target.updatedAt = new Date().toISOString()
      await this.writeRegistry(registry)
      return toPublicUser(target)
    })
  }

  /**
   * 删除指定用户（仅从用户清单移除，调用方负责吊销会话并归档其 JSON 配置文件）。
   * 禁止删除最后一个启用状态的管理员。
   */
  async deleteUser(id: string): Promise<PublicUser> {
    return this.mutex.run('users', async () => {
      const registry = await this.readRegistry()
      const index = registry.users.findIndex((u) => u.id === id)
      if (index === -1) {
        throw new UserStoreError(404, 'USER_NOT_FOUND', '目标用户不存在')
      }

      const target = registry.users[index]
      if (target.role === 'admin' && target.enabled && this.countEnabledAdmins(registry.users, target.id) === 0) {
        throw new UserStoreError(400, 'LAST_ADMIN_PROTECTED', '不能删除最后一名启用状态的管理员')
      }

      registry.users.splice(index, 1)
      await this.writeRegistry(registry)
      return toPublicUser(target)
    })
  }
}
