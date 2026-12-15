// @vitest-environment node
import { createServer, type Server } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCustomServer } from './app'
import { normalizeUsername } from './password'

/** 轻量 HTTP 请求辅助函数，支持手动携带并收集 Cookie */
async function httpRequest(
  baseUrl: string,
  path: string,
  options: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (options.cookie) headers.Cookie = options.cookie
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'

  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })

  const rawText = await response.text()
  let json: Record<string, unknown> = {}
  if (rawText) {
    try {
      json = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      // 允许 204 等空响应
    }
  }

  const setCookie = response.headers.get('set-cookie')
  const cookiePair = setCookie ? setCookie.split(';')[0] : null
  return { status: response.status, json, setCookie, cookiePair, headers: response.headers }
}

describe('自托管多用户认证与 JSON 配置服务端', () => {
  let tempDir = ''
  let server: Server
  let baseUrl = ''

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'gpt-img-custom-server-'))
    const ctx = createCustomServer({
      dataDir: tempDir,
      sessionTtlDays: 7,
      rateLimit: { windowMs: 60_000, maxFailures: 3, lockMs: 60_000 },
    })
    await ctx.userStore.ensureInitialAdmin('admin', 'admin-pass-123')

    server = createServer((req, res) => {
      void ctx.handler(req, res)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(tempDir, { recursive: true, force: true })
  })

  it('校验用户名规则并拒绝路径穿越字符', () => {
    expect(normalizeUsername('Alice_01')).toBe('alice_01')
    expect(normalizeUsername('../etc/passwd')).toBeNull()
    expect(normalizeUsername('a')).toBeNull()
    expect(normalizeUsername('bad name')).toBeNull()
  })

  it('完成登录鉴权、auth_request 校验、登出与安全 Cookie 标记', async () => {
    // 未登录时 /auth/verify 返回 401，防止匿名蹭用 /api-proxy/
    const unauthVerify = await httpRequest(baseUrl, '/custom-api/auth/verify')
    expect(unauthVerify.status).toBe(401)

    const loginRes = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-Proto': 'https' },
      body: { username: 'admin', password: 'admin-pass-123' },
    })
    expect(loginRes.status).toBe(200)
    expect(loginRes.setCookie).toContain('HttpOnly')
    expect(loginRes.setCookie).toContain('SameSite=Lax')
    expect(loginRes.setCookie).toContain('Secure')
    expect(loginRes.cookiePair).toBeTruthy()

    const authVerify = await httpRequest(baseUrl, '/custom-api/auth/verify', {
      cookie: loginRes.cookiePair!,
    })
    expect(authVerify.status).toBe(204)

    const meRes = await httpRequest(baseUrl, '/custom-api/auth/me', {
      cookie: loginRes.cookiePair!,
    })
    expect(meRes.status).toBe(200)
    expect(meRes.json.authenticated).toBe(true)

    // 登出后原会话立即失效
    const logoutRes = await httpRequest(baseUrl, '/custom-api/auth/logout', {
      method: 'POST',
      cookie: loginRes.cookiePair!,
    })
    expect(logoutRes.status).toBe(200)

    const verifyAfterLogout = await httpRequest(baseUrl, '/custom-api/auth/verify', {
      cookie: loginRes.cookiePair!,
    })
    expect(verifyAfterLogout.status).toBe(401)
  })

  it('连续输错密码触发内存限流防暴力破解', async () => {
    const r1 = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-1' },
    })
    const r2 = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-2' },
    })
    const r3 = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-3' },
    })
    expect(r1.status).toBe(401)
    expect(r2.status).toBe(401)
    expect(r3.status).toBe(429)
    expect(r3.headers.get('retry-after')).toBeTruthy()
  })

  it('支持多用户 JSON 配置隔离、手工编辑后的乐观锁冲突检测与语法损坏保护', async () => {
    const adminLogin = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin-pass-123' },
    })
    const adminCookie = adminLogin.cookiePair!

    // 创建普通用户 alice
    const createAlice = await httpRequest(baseUrl, '/custom-api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'alice', password: 'alice-password', role: 'user' },
    })
    expect(createAlice.status).toBe(201)

    const aliceLogin = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'alice', password: 'alice-password' },
    })
    const aliceCookie = aliceLogin.cookiePair!

    // 普通用户无法访问管理员接口
    const forbidden = await httpRequest(baseUrl, '/custom-api/admin/users', {
      cookie: aliceCookie,
    })
    expect(forbidden.status).toBe(403)

    // 首次读取返回空配置
    const initial = await httpRequest(baseUrl, '/custom-api/config', { cookie: aliceCookie })
    expect(initial.status).toBe(200)
    expect(initial.json.exists).toBe(false)
    expect(initial.json.revision).toBeNull()

    // 首次保存生成明文可读 JSON 文件
    const save1 = await httpRequest(baseUrl, '/custom-api/config', {
      method: 'PUT',
      cookie: aliceCookie,
      body: {
        baseRevision: null,
        data: { settings: { apiKey: 'sk-alice-1', language: 'zh-CN' } },
      },
    })
    expect(save1.status).toBe(200)
    const rev1 = save1.json.revision as string
    expect(rev1).toBeTruthy()

    // 确认管理员与 alice 的配置完全隔离
    const adminConfig = await httpRequest(baseUrl, '/custom-api/config', { cookie: adminCookie })
    expect(adminConfig.json.exists).toBe(false)

    // 模拟运维直接在服务器手工编辑 alice.json
    const aliceFilePath = join(tempDir, 'configs', 'alice.json')
    const diskText = await readFile(aliceFilePath, 'utf-8')
    expect(diskText).toContain('sk-alice-1')
    await writeFile(
      aliceFilePath,
      JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), data: { settings: { apiKey: 'sk-manual-edit' } } }, null, 2),
      'utf-8',
    )

    // 客户端携带过期版本号 rev1 写入时必须被 409 拒绝，防止覆盖运维手改配置
    const conflictSave = await httpRequest(baseUrl, '/custom-api/config', {
      method: 'PUT',
      cookie: aliceCookie,
      body: {
        baseRevision: rev1,
        data: { settings: { apiKey: 'sk-stale-browser' } },
      },
    })
    expect(conflictSave.status).toBe(409)
    expect(conflictSave.json.code).toBe('CONFIG_CONFLICT')

    // 使用 force: true 时允许用户显式强制覆盖
    const forceSave = await httpRequest(baseUrl, '/custom-api/config', {
      method: 'PUT',
      cookie: aliceCookie,
      body: {
        baseRevision: rev1,
        force: true,
        data: { settings: { apiKey: 'sk-forced' } },
      },
    })
    expect(forceSave.status).toBe(200)
    const rev2 = forceSave.json.revision as string

    // 模拟运维手工改坏 JSON 语法：读取与非强制保存均返回 422 且拒绝覆盖原文件
    await writeFile(aliceFilePath, '{ "broken": ', 'utf-8')
    const brokenRead = await httpRequest(baseUrl, '/custom-api/config', { cookie: aliceCookie })
    expect(brokenRead.status).toBe(422)
    expect(brokenRead.json.code).toBe('CONFIG_SYNTAX_ERROR')

    const brokenWrite = await httpRequest(baseUrl, '/custom-api/config', {
      method: 'PUT',
      cookie: aliceCookie,
      body: {
        baseRevision: rev2,
        data: { settings: { apiKey: 'should-not-overwrite' } },
      },
    })
    expect(brokenWrite.status).toBe(422)
    expect(await readFile(aliceFilePath, 'utf-8')).toBe('{ "broken": ')
  })

  it('保护最后一名管理员、支持用户改密吊销旧会话、并在删除用户时自动归档配置文件', async () => {
    const adminLogin = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'admin-pass-123' },
    })
    const adminCookie = adminLogin.cookiePair!
    const adminId = (adminLogin.json.user as { id: string }).id

    // 不能停用、降级或删除最后一名启用状态的管理员
    const disableLast = await httpRequest(baseUrl, `/custom-api/admin/users/${adminId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { enabled: false },
    })
    expect(disableLast.status).toBe(400)
    expect(disableLast.json.code).toBe('LAST_ADMIN_PROTECTED')

    const deleteLast = await httpRequest(baseUrl, `/custom-api/admin/users/${adminId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    })
    expect(deleteLast.status).toBe(400)

    // 创建用户 bob 并写入配置文件
    const createBob = await httpRequest(baseUrl, '/custom-api/admin/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { username: 'bob', password: 'bob-password-1', role: 'user' },
    })
    const bobId = (createBob.json.user as { id: string }).id

    const bobLogin1 = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'bob', password: 'bob-password-1' },
    })
    const bobLogin2 = await httpRequest(baseUrl, '/custom-api/auth/login', {
      method: 'POST',
      body: { username: 'bob', password: 'bob-password-1' },
    })
    const bobCookie1 = bobLogin1.cookiePair!
    const bobCookie2 = bobLogin2.cookiePair!

    await httpRequest(baseUrl, '/custom-api/config', {
      method: 'PUT',
      cookie: bobCookie1,
      body: { baseRevision: null, data: { settings: { apiKey: 'sk-bob-secret' } } },
    })

    // bob 在终端 1 改密后，终端 2 的旧会话必须立即失效
    const changePw = await httpRequest(baseUrl, '/custom-api/auth/change-password', {
      method: 'POST',
      cookie: bobCookie1,
      body: { currentPassword: 'bob-password-1', newPassword: 'bob-password-2' },
    })
    expect(changePw.status).toBe(200)
    const bobFreshCookie = changePw.cookiePair!
    expect(bobFreshCookie).not.toBe(bobCookie1)

    const verifyOld = await httpRequest(baseUrl, '/custom-api/auth/verify', { cookie: bobCookie2 })
    expect(verifyOld.status).toBe(401)
    const verifyFresh = await httpRequest(baseUrl, '/custom-api/auth/verify', { cookie: bobFreshCookie })
    expect(verifyFresh.status).toBe(204)

    // 管理员删除 bob：吊销会话且配置文件归档至 archived/
    const deleteBob = await httpRequest(baseUrl, `/custom-api/admin/users/${bobId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    })
    expect(deleteBob.status).toBe(200)
    expect(deleteBob.json.archived).toBe(true)

    const verifyDeleted = await httpRequest(baseUrl, '/custom-api/auth/verify', { cookie: bobFreshCookie })
    expect(verifyDeleted.status).toBe(401)

    const archivedFiles = await readdir(join(tempDir, 'archived'))
    expect(archivedFiles.some((name) => name.startsWith('bob-') && name.endsWith('.json'))).toBe(true)
  })
})
