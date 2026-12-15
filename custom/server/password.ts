import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

/** 用户名合法规则：字母或数字开头，长度 2~32，仅允许字母、数字、下划线和短横线，彻底杜绝路径穿越 */
const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,31}$/

/** 密码最小长度限制 */
export const MIN_PASSWORD_LENGTH = 6
/** 密码最大长度限制，避免超长输入引发哈希耗时放大 */
export const MAX_PASSWORD_LENGTH = 128

/** scrypt 关键参数（遵循 OWASP 交互式登录推荐，兼顾安全性与低配容器延迟） */
const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEY_LEN = 64
const SALT_BYTES = 16

/**
 * 规范化并校验用户名。
 * 统一转为小写，确保在大小写不敏感文件系统（如 Windows/macOS）与 Linux 之间行为完全一致。
 */
export function normalizeUsername(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase()
  if (!USERNAME_PATTERN.test(trimmed)) return null
  return trimmed
}

/** 校验明文密码长度是否满足安全基线 */
export function validatePassword(raw: string): string | null {
  if (typeof raw !== 'string') return '密码不能为空'
  if (raw.length < MIN_PASSWORD_LENGTH) return `密码长度至少需要 ${MIN_PASSWORD_LENGTH} 位`
  if (raw.length > MAX_PASSWORD_LENGTH) return `密码长度不能超过 ${MAX_PASSWORD_LENGTH} 位`
  return null
}

/** 异步封装 Node 内置 scrypt 派生函数 */
function deriveScryptKey(password: string, salt: Buffer, n: number, r: number, p: number, keyLen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLen, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, derivedKey) => {
      if (err) {
        reject(err)
        return
      }
      resolve(derivedKey)
    })
  })
}

/**
 * 使用独立随机盐生成 scrypt 密码哈希字符串。
 * 格式：scrypt$<N>$<r>$<p>$<saltHex>$<hashHex>
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES)
  const derived = await deriveScryptKey(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEY_LEN)
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`
}

/**
 * 以常量时间比较校验明文密码是否匹配已存哈希，防止计时侧信道攻击。
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false

  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || n <= 0 || r <= 0 || p <= 0) {
    return false
  }

  const salt = Buffer.from(parts[4], 'hex')
  const expected = Buffer.from(parts[5], 'hex')
  if (salt.length === 0 || expected.length === 0) return false

  const actual = await deriveScryptKey(password, salt, n, r, p, expected.length)
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}
