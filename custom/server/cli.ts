import { resolve } from 'node:path'
import { UserConfigStore } from './configStore'
import { SessionStore } from './sessionStore'
import { type UserRole } from './types'
import { UserStore } from './userStore'

/**
 * 运维命令行工具：用于在服务器无界面环境下管理用户清单、重置忘记的管理员密码等。
 *
 * 用法示例：
 *   npm run user:custom -- list
 *   npm run user:custom -- add <username> <password> [--admin]
 *   npm run user:custom -- reset-password <username> <newPassword>
 *   npm run user:custom -- enable <username>
 *   npm run user:custom -- disable <username>
 *   npm run user:custom -- set-role <username> <admin|user>
 *   npm run user:custom -- delete <username>
 */
function printHelp() {
  console.log(`自托管用户管理 CLI（数据目录可通过 CUSTOM_DATA_DIR 指定，默认 ./custom-data）

子命令：
  list                                 列出所有用户
  add <username> <password> [--admin]  新增用户（加 --admin 设为管理员）
  reset-password <username> <password> 重置密码并立即吊销其全部会话
  enable <username>                    启用用户
  disable <username>                   停用用户并立即吊销其全部会话
  set-role <username> <admin|user>     调整用户角色
  delete <username>                    删除用户、吊销会话并归档其 JSON 配置文件
`)
}

async function runCli() {
  const args = process.argv.slice(2)
  const command = args[0]
  if (!command || command === '-h' || command === '--help') {
    printHelp()
    return
  }

  const dataDir = resolve(process.env.CUSTOM_DATA_DIR ?? './custom-data')
  const userStore = new UserStore(dataDir)
  const sessionStore = new SessionStore(dataDir)
  const configStore = new UserConfigStore(dataDir)

  if (command === 'list') {
    const users = await userStore.listUsers()
    if (users.length === 0) {
      console.log('（暂无用户）')
      return
    }
    for (const user of users) {
      const statusText = user.enabled ? '启用' : '停用'
      console.log(`${user.username}\t角色=${user.role}\t状态=${statusText}\tID=${user.id}`)
    }
    return
  }

  if (command === 'add') {
    const username = args[1]
    const password = args[2]
    const isAdmin = args.includes('--admin')
    if (!username || !password) {
      console.error('用法：add <username> <password> [--admin]')
      process.exitCode = 1
      return
    }
    const created = await userStore.createUser({
      username,
      password,
      role: isAdmin ? 'admin' : 'user',
    })
    console.log(`已创建用户：${created.username}（角色：${created.role}）`)
    return
  }

  const username = args[1]
  if (!username) {
    printHelp()
    process.exitCode = 1
    return
  }

  const target = await userStore.findByUsername(username)
  if (!target) {
    console.error(`用户不存在：${username}`)
    process.exitCode = 1
    return
  }

  if (command === 'reset-password') {
    const newPassword = args[2]
    if (!newPassword) {
      console.error('用法：reset-password <username> <newPassword>')
      process.exitCode = 1
      return
    }
    await userStore.updateUser(target.id, { password: newPassword })
    await sessionStore.revokeAllForUser(target.id)
    console.log(`已重置用户“${target.username}”密码并吊销全部旧会话`)
    return
  }

  if (command === 'enable' || command === 'disable') {
    const enabled = command === 'enable'
    const res = await userStore.updateUser(target.id, { enabled })
    if (res.shouldRevokeSessions) {
      await sessionStore.revokeAllForUser(target.id)
    }
    console.log(`已${enabled ? '启用' : '停用'}用户：${target.username}`)
    return
  }

  if (command === 'set-role') {
    const role = args[2] as UserRole
    if (role !== 'admin' && role !== 'user') {
      console.error('用法：set-role <username> <admin|user>')
      process.exitCode = 1
      return
    }
    await userStore.updateUser(target.id, { role })
    console.log(`已将用户“${target.username}”角色调整为：${role}`)
    return
  }

  if (command === 'delete') {
    await userStore.deleteUser(target.id)
    await sessionStore.revokeAllForUser(target.id)
    const archived = await configStore.archive(target.username)
    console.log(
      archived
        ? `已删除用户“${target.username}”，其配置文件已归档至：${archived}`
        : `已删除用户“${target.username}”（该用户尚无配置文件）`,
    )
    return
  }

  console.error(`未知子命令：${command}`)
  printHelp()
  process.exitCode = 1
}

void runCli().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
