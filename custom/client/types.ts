/**
 * 前端自托管登录与服务端 JSON 配置同步的共享类型定义。
 */

export type CustomUserRole = 'admin' | 'user'

export interface CustomUser {
  id: string
  username: string
  role: CustomUserRole
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface AuthMeResponse {
  authenticated: boolean
  initialized: boolean
  user: CustomUser | null
}

export interface RemoteConfigResponse {
  exists: boolean
  data: Record<string, unknown> | null
  revision: string | null
  updatedAt: string | null
}

export interface SaveRemoteConfigResponse {
  ok: true
  revision: string
  updatedAt: string
}

/** 前端同步状态机 */
export type ConfigSyncStatus =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'error'
  | 'conflict'
  | 'syntax_error'
  | 'unauthorized'

/** 订阅同步状态总线时广播的快照 */
export interface RemoteStorageSnapshot {
  status: ConfigSyncStatus
  revision: string | null
  updatedAt: string | null
  errorMessage: string | null
  conflictRemote: RemoteConfigResponse | null
}
