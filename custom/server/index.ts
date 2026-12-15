import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createCustomServer } from './app'

/**
 * 独立轻量 Node.js 认证与 JSON 配置服务端启动入口。
 * 默认监听 127.0.0.1:8788，生产容器由 Nginx 将 /custom-api/ 与 /api-proxy/ 鉴权转发至此。
 */
async function main() {
  const host = process.env.CUSTOM_SERVER_HOST ?? '127.0.0.1'
  const port = Number(process.env.CUSTOM_SERVER_PORT ?? '8788')
  const dataDir = resolve(process.env.CUSTOM_DATA_DIR ?? './custom-data')
  const sessionTtlDays = Number(process.env.CUSTOM_SESSION_TTL_DAYS ?? '7')
  const trustProxy = process.env.CUSTOM_TRUST_PROXY !== 'false'

  const ctx = createCustomServer({
    dataDir,
    sessionTtlDays,
    trustProxy,
  })

  // 仅当用户清单为空且配置了初始管理员环境变量时自动初始化默认管理员
  const initAdminUser = process.env.CUSTOM_ADMIN_USERNAME?.trim() ?? ''
  const initAdminPass = process.env.CUSTOM_ADMIN_PASSWORD ?? ''
  if (initAdminUser && initAdminPass) {
    const created = await ctx.userStore.ensureInitialAdmin(initAdminUser, initAdminPass)
    if (created) {
      console.log(`[custom-server] 已初始化默认管理员：${created.username}`)
    }
  } else if (!(await ctx.userStore.isInitialized())) {
    console.warn('[custom-server] 当前尚无任何用户，请设置 CUSTOM_ADMIN_USERNAME / CUSTOM_ADMIN_PASSWORD 或运行运维 CLI 创建管理员')
  }

  const server = createServer((req, res) => {
    void ctx.handler(req, res)
  })

  // 优雅关闭，防止容器停止时中断正在进行的 JSON 原子写入
  const shutdown = (signal: string) => {
    console.log(`[custom-server] 收到 ${signal}，正在关闭服务...`)
    server.close(() => {
      process.exit(0)
    })
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))

  server.listen(port, host, () => {
    console.log(`[custom-server] 服务已启动：http://${host}:${port}（数据目录：${dataDir}）`)
  })
}

void main().catch((err) => {
  console.error('[custom-server] 启动失败：', err)
  process.exit(1)
})
