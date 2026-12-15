import { type IncomingMessage, type ServerResponse } from 'node:http'
import { JsonSyntaxError } from './atomicFile'
import { UserConfigStore } from './configStore'
import { LoginRateLimiter } from './rateLimit'
import { SessionStore } from './sessionStore'
import { type PublicUser, type UserRole } from './types'
import { toPublicUser, UserStore, UserStoreError } from './userStore'

/** 会话 Cookie 名称 */
export const SESSION_COOKIE_NAME = 'gpt_img_session'

/** 单个接口请求体最大字节数（2MB 足够容纳纯配置 JSON 且可抵御恶意大包攻击） */
const MAX_BODY_BYTES = 2 * 1024 * 1024

export interface CustomServerOptions {
  /** 数据根目录（存放 users.json、sessions.json、configs/、archived/） */
  dataDir: string
  /** 会话有效期（天），默认 7 */
  sessionTtlDays?: number
  /** 是否信任反向代理传递的 X-Forwarded-For / X-Forwarded-Proto，默认 true */
  trustProxy?: boolean
  /** 登录限流自定义参数（测试时可传入更小的阈值） */
  rateLimit?: {
    windowMs?: number
    maxFailures?: number
    lockMs?: number
  }
}

export interface CustomServerContext {
  userStore: UserStore
  sessionStore: SessionStore
  configStore: UserConfigStore
  rateLimiter: LoginRateLimiter
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
}

/** 解析请求头中的 Cookie 键值对 */
function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {}
  const result: Record<string, string> = {}
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex <= 0) continue
    const key = part.slice(0, eqIndex).trim()
    const rawVal = part.slice(eqIndex + 1).trim()
    try {
      result[key] = decodeURIComponent(rawVal)
    } catch {
      result[key] = rawVal
    }
  }
  return result
}

/** 判断本次请求是否通过 HTTPS 访问，用于自动开启 Cookie 的 Secure 属性 */
function isHttpsRequest(req: IncomingMessage, trustProxy: boolean): boolean {
  const encrypted = 'encrypted' in req.socket && Boolean((req.socket as { encrypted?: boolean }).encrypted)
  if (encrypted) return true
  if (!trustProxy) return false
  const proto = req.headers['x-forwarded-proto']
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https'
  }
  return false
}

/** 提取客户端 IP，用于登录防暴力破解限流 */
function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim()
    }
    const realIp = req.headers['x-real-ip']
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim()
    }
  }
  return req.socket.remoteAddress ?? 'unknown'
}

/** 构造安全的 HttpOnly 会话 Cookie 头 */
function buildSessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

/** 统一输出禁止缓存的 JSON 响应 */
function sendJson(res: ServerResponse, statusCode: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {}),
  })
  res.end(payload)
}

/** 安全读取并解析 JSON 请求体，超出大小限制时拒绝 */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    totalBytes += buf.length
    if (totalBytes > MAX_BODY_BYTES) {
      throw new UserStoreError(413, 'PAYLOAD_TOO_LARGE', '请求体体积超过限制')
    }
    chunks.push(buf)
  }

  const text = Buffer.concat(chunks).toString('utf-8').trim()
  if (!text) return {}

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new UserStoreError(400, 'INVALID_JSON', '请求体不是合法的 JSON 格式')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UserStoreError(400, 'INVALID_JSON_OBJECT', '请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

/**
 * 创建自托管多用户认证与 JSON 配置服务端上下文。
 * 返回标准 Node HTTP handler，既可用于独立服务监听，也可直接用于自动化测试。
 */
export function createCustomServer(options: CustomServerOptions): CustomServerContext {
  const userStore = new UserStore(options.dataDir)
  const sessionStore = new SessionStore(options.dataDir, options.sessionTtlDays)
  const configStore = new UserConfigStore(options.dataDir)
  const rateLimiter = new LoginRateLimiter(options.rateLimit)
  const trustProxy = options.trustProxy !== false

  /**
   * 校验当前请求的登录会话并确保归属用户仍处于启用状态。
   * 若会话刚触发滑动续期，顺带返回刷新后的 Set-Cookie 头。
   */
  async function resolveAuth(
    req: IncomingMessage,
  ): Promise<{ user: PublicUser; token: string; refreshCookie?: string } | null> {
    const cookies = parseCookies(req.headers.cookie)
    const token = cookies[SESSION_COOKIE_NAME]
    if (!token) return null

    const verified = await sessionStore.verify(token)
    if (!verified) return null

    const userRecord = await userStore.findById(verified.record.userId)
    if (!userRecord || !userRecord.enabled) {
      await sessionStore.revoke(token)
      return null
    }

    const refreshCookie = verified.renewed
      ? buildSessionCookie(token, sessionStore.getTtlMs() / 1000, isHttpsRequest(req, trustProxy))
      : undefined

    return {
      user: toPublicUser(userRecord),
      token,
      refreshCookie,
    }
  }

  /** 要求管理员权限，未登录返回 401，非管理员返回 403 */
  async function requireAdmin(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<{ user: PublicUser; token: string; refreshCookie?: string } | null> {
    const auth = await resolveAuth(req)
    if (!auth) {
      sendJson(res, 401, { code: 'UNAUTHORIZED', message: '请先登录' })
      return null
    }
    if (auth.user.role !== 'admin') {
      sendJson(res, 403, { code: 'FORBIDDEN', message: '需要管理员权限' })
      return null
    }
    return auth
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase()
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname

    try {
      // 1. 健康检查
      if (method === 'GET' && pathname === '/custom-api/health') {
        sendJson(res, 200, { ok: true })
        return
      }

      // 2. Nginx auth_request 专用鉴权端点：保护 /api-proxy/ 不被未登录访问
      if ((method === 'GET' || method === 'HEAD') && pathname === '/custom-api/auth/verify') {
        const auth = await resolveAuth(req)
        if (!auth) {
          res.writeHead(401, { 'Cache-Control': 'no-store' })
          res.end()
          return
        }
        const headers: Record<string, string> = {
          'Cache-Control': 'no-store',
          'X-Custom-User': auth.user.username,
        }
        if (auth.refreshCookie) headers['Set-Cookie'] = auth.refreshCookie
        res.writeHead(204, headers)
        res.end()
        return
      }

      // 3. 查询当前登录态与初始化状态
      if (method === 'GET' && pathname === '/custom-api/auth/me') {
        const initialized = await userStore.isInitialized()
        const auth = await resolveAuth(req)
        if (!auth) {
          sendJson(res, 200, { authenticated: false, initialized, user: null })
          return
        }
        sendJson(
          res,
          200,
          { authenticated: true, initialized, user: auth.user },
          auth.refreshCookie ? { 'Set-Cookie': auth.refreshCookie } : undefined,
        )
        return
      }

      // 4. 登录接口（带 IP + 用户名维度限流）
      if (method === 'POST' && pathname === '/custom-api/auth/login') {
        const body = await readJsonBody(req)
        const rawUsername = typeof body.username === 'string' ? body.username.trim().toLowerCase() : ''
        const password = typeof body.password === 'string' ? body.password : ''

        if (!rawUsername || !password) {
          sendJson(res, 400, { code: 'MISSING_CREDENTIALS', message: '请输入用户名和密码' })
          return
        }

        const clientIp = getClientIp(req, trustProxy)
        const ipKey = `ip:${clientIp}`
        const accountKey = `acct:${clientIp}:${rawUsername}`
        const retryAfter = Math.max(rateLimiter.check(ipKey), rateLimiter.check(accountKey))
        if (retryAfter > 0) {
          sendJson(
            res,
            429,
            { code: 'RATE_LIMITED', retryAfter, message: `尝试次数过多，请在 ${retryAfter} 秒后重试` },
            { 'Retry-After': String(retryAfter) },
          )
          return
        }

        const user = await userStore.authenticate(rawUsername, password)
        if (!user) {
          const lockedSeconds = Math.max(
            rateLimiter.recordFailure(ipKey),
            rateLimiter.recordFailure(accountKey),
          )
          if (lockedSeconds > 0) {
            sendJson(
              res,
              429,
              { code: 'RATE_LIMITED', retryAfter: lockedSeconds, message: `连续失败次数过多，请在 ${lockedSeconds} 秒后重试` },
              { 'Retry-After': String(lockedSeconds) },
            )
            return
          }
          sendJson(res, 401, { code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' })
          return
        }

        if (!user.enabled) {
          sendJson(res, 403, { code: 'USER_DISABLED', message: '该账号已被停用，请联系管理员' })
          return
        }

        rateLimiter.recordSuccess(accountKey)
        const session = await sessionStore.create(user.id)
        const cookie = buildSessionCookie(session.token, sessionStore.getTtlMs() / 1000, isHttpsRequest(req, trustProxy))
        sendJson(res, 200, { user: toPublicUser(user) }, { 'Set-Cookie': cookie })
        return
      }

      // 5. 退出登录（吊销当前会话并清除 Cookie）
      if (method === 'POST' && pathname === '/custom-api/auth/logout') {
        const cookies = parseCookies(req.headers.cookie)
        const token = cookies[SESSION_COOKIE_NAME]
        if (token) {
          await sessionStore.revoke(token)
        }
        const clearCookie = buildSessionCookie('', 0, isHttpsRequest(req, trustProxy))
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie })
        return
      }

      // 6. 当前登录用户修改自己的密码（成功后吊销所有旧会话并签发新会话）
      if (method === 'POST' && pathname === '/custom-api/auth/change-password') {
        const auth = await resolveAuth(req)
        if (!auth) {
          sendJson(res, 401, { code: 'UNAUTHORIZED', message: '登录状态已失效，请重新登录' })
          return
        }

        const body = await readJsonBody(req)
        const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
        const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
        await userStore.changeOwnPassword(auth.user.id, currentPassword, newPassword)

        // 吊销全部旧会话防止其他设备继续保持旧凭证，并为当前请求换发全新会话
        await sessionStore.revokeAllForUser(auth.user.id)
        const freshSession = await sessionStore.create(auth.user.id)
        const cookie = buildSessionCookie(freshSession.token, sessionStore.getTtlMs() / 1000, isHttpsRequest(req, trustProxy))
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie })
        return
      }

      // 7. 读取当前登录用户的 JSON 配置档案
      if (method === 'GET' && pathname === '/custom-api/config') {
        const auth = await resolveAuth(req)
        if (!auth) {
          sendJson(res, 401, { code: 'UNAUTHORIZED', message: '登录状态已失效，请重新登录' })
          return
        }

        const config = await configStore.read(auth.user.username)
        sendJson(
          res,
          200,
          config,
          auth.refreshCookie ? { 'Set-Cookie': auth.refreshCookie } : undefined,
        )
        return
      }

      // 8. 保存当前登录用户的 JSON 配置档案（带配置版本乐观锁与强制覆盖选项）
      if (method === 'PUT' && pathname === '/custom-api/config') {
        const auth = await resolveAuth(req)
        if (!auth) {
          sendJson(res, 401, { code: 'UNAUTHORIZED', message: '登录状态已失效，请重新登录' })
          return
        }

        const body = await readJsonBody(req)
        const data = body.data
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          sendJson(res, 400, { code: 'INVALID_CONFIG', message: '配置数据必须是 JSON 对象' })
          return
        }
        const baseRevision = typeof body.baseRevision === 'string' ? body.baseRevision : null
        const force = body.force === true

        const result = await configStore.write(auth.user.username, {
          data: data as Record<string, unknown>,
          baseRevision,
          force,
        })

        if (!result.ok) {
          if (result.reason === 'conflict') {
            sendJson(res, 409, {
              code: 'CONFIG_CONFLICT',
              message: '服务端配置文件已在外部或其它设备更新，请重新加载或选择强制覆盖',
              current: result.current,
            })
            return
          }
          sendJson(res, 422, {
            code: 'CONFIG_SYNTAX_ERROR',
            message: result.message,
          })
          return
        }

        sendJson(
          res,
          200,
          { ok: true, revision: result.revision, updatedAt: result.updatedAt },
          auth.refreshCookie ? { 'Set-Cookie': auth.refreshCookie } : undefined,
        )
        return
      }

      // 9. 管理员：列出全部用户
      if (method === 'GET' && pathname === '/custom-api/admin/users') {
        const auth = await requireAdmin(req, res)
        if (!auth) return
        const users = await userStore.listUsers()
        sendJson(res, 200, { users }, auth.refreshCookie ? { 'Set-Cookie': auth.refreshCookie } : undefined)
        return
      }

      // 10. 管理员：新增用户
      if (method === 'POST' && pathname === '/custom-api/admin/users') {
        const auth = await requireAdmin(req, res)
        if (!auth) return
        const body = await readJsonBody(req)
        const role: UserRole = body.role === 'admin' ? 'admin' : 'user'
        const created = await userStore.createUser({
          username: typeof body.username === 'string' ? body.username : '',
          password: typeof body.password === 'string' ? body.password : '',
          role,
          enabled: body.enabled !== false,
        })
        sendJson(res, 201, { user: created })
        return
      }

      // 11. 管理员：更新或删除指定用户（/custom-api/admin/users/:id）
      const userMatch = /^\/custom-api\/admin\/users\/([^/]+)$/.exec(pathname)
      if (userMatch) {
        const targetId = decodeURIComponent(userMatch[1])

        if (method === 'PATCH') {
          const auth = await requireAdmin(req, res)
          if (!auth) return
          const body = await readJsonBody(req)
          const patch: { role?: UserRole; enabled?: boolean; password?: string } = {}
          if (body.role === 'admin' || body.role === 'user') patch.role = body.role
          if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
          if (typeof body.password === 'string' && body.password.length > 0) patch.password = body.password

          const updated = await userStore.updateUser(targetId, patch)
          if (updated.shouldRevokeSessions) {
            await sessionStore.revokeAllForUser(targetId)
          }
          sendJson(res, 200, { user: updated.user })
          return
        }

        if (method === 'DELETE') {
          const auth = await requireAdmin(req, res)
          if (!auth) return
          const deleted = await userStore.deleteUser(targetId)
          await sessionStore.revokeAllForUser(targetId)
          // 删除用户时自动归档备份其 JSON 配置文件，避免密钥配置不可逆丢失
          const archivedPath = await configStore.archive(deleted.username)
          sendJson(res, 200, {
            ok: true,
            user: deleted,
            archived: Boolean(archivedPath),
          })
          return
        }
      }

      sendJson(res, 404, { code: 'NOT_FOUND', message: '接口不存在' })
    } catch (err) {
      if (err instanceof UserStoreError) {
        sendJson(res, err.statusCode, { code: err.code, message: err.message })
        return
      }
      if (err instanceof JsonSyntaxError) {
        sendJson(res, 422, { code: 'CONFIG_SYNTAX_ERROR', message: err.message })
        return
      }
      console.error('自定义认证与配置服务未捕获异常：', err)
      sendJson(res, 500, { code: 'INTERNAL_ERROR', message: '服务端内部错误' })
    }
  }

  return {
    userStore,
    sessionStore,
    configStore,
    rateLimiter,
    handler,
  }
}
