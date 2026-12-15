import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * 标识磁盘 JSON 文件存在但内容语法损坏的专用错误，
 * 便于上层接口明确告知运维修复文件并拒绝静默覆盖。
 */
export class JsonSyntaxError extends Error {
  readonly filePath: string

  constructor(filePath: string, causeMessage: string) {
    super(`JSON 配置文件语法错误（${filePath}）：${causeMessage}`)
    this.name = 'JsonSyntaxError'
    this.filePath = filePath
  }
}

/**
 * 确保目录存在并尽力收紧权限（Linux/macOS 设为 0700；Windows 会自动忽略 POSIX mode）。
 */
export async function ensurePrivateDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: 0o700 })
}

/**
 * 读取并解析 UTF-8 JSON 文件。
 * - 文件不存在（ENOENT）返回 null
 * - JSON 语法损坏时抛出 JsonSyntaxError，绝不静默返回空对象
 */
export async function readJsonFile<T>(filePath: string): Promise<{ raw: string; parsed: T } | null> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf-8')
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException
    if (nodeErr.code === 'ENOENT') return null
    throw err
  }

  try {
    const parsed = JSON.parse(raw) as T
    return { raw, parsed }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new JsonSyntaxError(filePath, msg)
  }
}

/**
 * 以原子方式写入格式化后的明文 JSON 文件：
 * 1. 先写入同目录下的随机临时文件（2 空格缩进 + 末尾换行，便于手工阅读与编辑）
 * 2. 尝试收紧文件权限为 0600（仅当前用户可读写）
 * 3. 通过同目录 rename 原子替换目标文件，防止进程崩溃造成半截文件损坏
 */
export async function writeJsonFileAtomic(filePath: string, value: unknown): Promise<string> {
  const dir = dirname(filePath)
  await ensurePrivateDir(dir)

  const serialized = `${JSON.stringify(value, null, 2)}\n`
  const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`

  try {
    await writeFile(tempPath, serialized, { encoding: 'utf-8', mode: 0o600 })
    // Windows 不支持 POSIX chmod，忽略可能的异常但不影响原子落盘
    await chmod(tempPath, 0o600).catch(() => {})
    await rename(tempPath, filePath)
  } catch (err) {
    await unlink(tempPath).catch(() => {})
    throw err
  }

  return serialized
}

/**
 * 按键串行化的轻量内存互斥锁，避免同一用户并发写入同一个 JSON 文件发生竞态。
 */
export class KeyedMutex {
  private readonly queues = new Map<string, Promise<void>>()

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => {
      release = resolve
    })

    // 将当前任务串接到上一个任务的尾部，确保按到达顺序依次执行
    const tail = prev.then(() => next)
    this.queues.set(key, tail)

    await prev
    try {
      return await fn()
    } finally {
      release()
      // 仅当当前任务仍是队列尾部时才清理条目，避免误删后续排队者
      if (this.queues.get(key) === tail) {
        this.queues.delete(key)
      }
    }
  }
}
