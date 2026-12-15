/**
 * 自托管多用户认证与 JSON 配置服务端的共享类型定义。
 */

/** 用户角色：管理员可维护用户清单，普通用户仅管理自身密码与配置档案 */
export type UserRole = 'admin' | 'user'

/** 服务端用户清单中保存的单条用户记录 */
export interface UserRecord {
  /** 不可变的唯一用户标识，用于会话关联与本地工作区隔离 */
  id: string
  /** 登录用户名，同时用作服务端 JSON 配置文件名（仅允许安全字符） */
  username: string
  /** 角色权限 */
  role: UserRole
  /** 是否允许登录；停用时保留配置文件但吊销全部会话 */
  enabled: boolean
  /** scrypt 格式密码哈希（scrypt$N$r$p$saltHex$hashHex） */
  passwordHash: string
  /** 创建时间（ISO 8601） */
  createdAt: string
  /** 最近更新时间（ISO 8601） */
  updatedAt: string
}

/** 面向前端与 CLI 返回的脱敏用户信息（不含密码哈希） */
export interface PublicUser {
  id: string
  username: string
  role: UserRole
  enabled: boolean
  createdAt: string
  updatedAt: string
}

/** 用户清单文件（data/users.json）持久化结构 */
export interface UserRegistryFile {
  schemaVersion: 1
  users: UserRecord[]
}

/** 服务端会话记录（data/sessions.json） */
export interface SessionRecord {
  /** 会话令牌（仅保存在服务端与 HttpOnly Cookie 中） */
  token: string
  /** 归属用户的不可变 ID */
  userId: string
  /** 创建时间（毫秒时间戳） */
  createdAt: number
  /** 过期时间（毫秒时间戳，滑动续期时递增） */
  expiresAt: number
}

/** 会话持久化文件结构 */
export interface SessionStoreFile {
  schemaVersion: 1
  sessions: SessionRecord[]
}

/**
 * 服务端用户配置档案（data/configs/<username>.json）的顶层包装结构。
 * data 字段只保存前端纯配置子集（settings/params/syncConfig/dismissedPreset* 等），
 * 不包含与本地 IndexedDB 强绑定的瞬态状态与历史图片。
 */
export interface UserConfigFile {
  /** 配置文件结构版本，便于未来平滑演进 */
  schemaVersion: 1
  /** 最近一次写入时间（ISO 8601） */
  updatedAt: string
  /** 纯配置对象，保持结构清晰可读，支持运维手工编辑 */
  data: Record<string, unknown>
}

/** 读取用户配置档案后的返回结构 */
export interface ReadUserConfigResult {
  /** 配置文件是否已存在 */
  exists: boolean
  /** 解析后的纯配置数据；文件不存在时为 null */
  data: Record<string, unknown> | null
  /** 内容哈希版本标识（文件不存在时为 null），用于乐观锁冲突检测 */
  revision: string | null
  /** 最近更新时间；文件不存在时为 null */
  updatedAt: string | null
}

/** 写入用户配置档案的输入参数 */
export interface WriteUserConfigInput {
  /** 待写入的纯配置对象 */
  data: Record<string, unknown>
  /** 客户端上次读取到的配置版本；首次写入时为 null */
  baseRevision: string | null
  /** 为 true 时跳过乐观锁与语法损坏拦截，强制以客户端配置覆盖 */
  force?: boolean
}

/** 写入用户配置档案的结果 */
export type WriteUserConfigResult =
  | {
      ok: true
      revision: string
      updatedAt: string
    }
  | {
      ok: false
      reason: 'conflict'
      current: ReadUserConfigResult
    }
  | {
      ok: false
      reason: 'syntax_error'
      message: string
    }
