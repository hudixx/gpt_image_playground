import {
  type AuthMeResponse,
  type CustomUser,
  type CustomUserRole,
  type RemoteConfigResponse,
  type SaveRemoteConfigResponse,
} from './types'

/** 服务端接口返回的结构化业务错误 */
export class CustomApiError extends Error {
  readonly status: number
  readonly code: string
  readonly payload: Record<string, unknown>

  constructor(status: number, code: string, message: string, payload: Record<string, unknown> = {}) {
    super(message)
    this.name = 'CustomApiError'
    this.status = status
    this.code = code
    this.payload = payload
  }
}

/** 统一请求 /custom-api/* 的底层封装（始终携带同源 HttpOnly Cookie，禁用缓存） */
async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  }
  if (init.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
  })

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      const json = JSON.parse(rawText) as unknown
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>
      }
    } catch {
      // 网关异常可能返回非 JSON 文本，交由状态码兜底处理
    }
  }

  if (!response.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : `HTTP_${response.status}`
    const message = typeof parsed.message === 'string' ? parsed.message : `请求失败（HTTP ${response.status}）`
    throw new CustomApiError(response.status, code, message, parsed)
  }

  return parsed as T
}

export function fetchAuthMe(): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>('/custom-api/auth/me')
}

export function loginWithPassword(username: string, password: string): Promise<{ user: CustomUser }> {
  return requestJson<{ user: CustomUser }>('/custom-api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/custom-api/auth/logout', {
    method: 'POST',
  })
}

export function changeOwnPassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/custom-api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  })
}

export function fetchRemoteConfig(): Promise<RemoteConfigResponse> {
  return requestJson<RemoteConfigResponse>('/custom-api/config')
}

export function saveRemoteConfig(
  data: Record<string, unknown>,
  baseRevision: string | null,
  options: { force?: boolean; keepalive?: boolean } = {},
): Promise<SaveRemoteConfigResponse> {
  return requestJson<SaveRemoteConfigResponse>('/custom-api/config', {
    method: 'PUT',
    keepalive: options.keepalive,
    body: JSON.stringify({
      data,
      baseRevision,
      force: options.force === true,
    }),
  })
}

export function listAdminUsers(): Promise<{ users: CustomUser[] }> {
  return requestJson<{ users: CustomUser[] }>('/custom-api/admin/users')
}

export function createAdminUser(input: {
  username: string
  password: string
  role: CustomUserRole
}): Promise<{ user: CustomUser }> {
  return requestJson<{ user: CustomUser }>('/custom-api/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateAdminUser(
  userId: string,
  patch: { role?: CustomUserRole; enabled?: boolean; password?: string },
): Promise<{ user: CustomUser }> {
  return requestJson<{ user: CustomUser }>(`/custom-api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteAdminUser(userId: string): Promise<{ ok: boolean; archived: boolean }> {
  return requestJson<{ ok: boolean; archived: boolean }>(`/custom-api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  })
}
