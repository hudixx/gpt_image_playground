/**
 * 内存滑动窗口登录限流器，用于防止针对账号密码的暴力破解。
 */

interface BucketEntry {
  /** 窗口内连续失败的时间戳列表（毫秒） */
  failures: number[]
  /** 被锁定截止时间（毫秒），未锁定时为 0 */
  lockedUntil: number
}

export interface RateLimitOptions {
  /** 统计窗口时长（毫秒），默认 10 分钟 */
  windowMs?: number
  /** 窗口内允许的最大连续失败次数，默认 8 次 */
  maxFailures?: number
  /** 触发限流后的锁定时长（毫秒），默认 5 分钟 */
  lockMs?: number
}

export class LoginRateLimiter {
  private readonly windowMs: number
  private readonly maxFailures: number
  private readonly lockMs: number
  private readonly buckets = new Map<string, BucketEntry>()

  constructor(opts: RateLimitOptions = {}) {
    this.windowMs = opts.windowMs ?? 10 * 60 * 1000
    this.maxFailures = opts.maxFailures ?? 8
    this.lockMs = opts.lockMs ?? 5 * 60 * 1000
  }

  /**
   * 检查指定键（如 IP 或 IP+用户名）当前是否处于限流锁定状态。
   * 返回剩余锁定秒数；0 表示允许继续尝试。
   */
  check(key: string, now = Date.now()): number {
    const entry = this.buckets.get(key)
    if (!entry) return 0

    // 处于锁定期内，直接返回向上取整的剩余秒数
    if (entry.lockedUntil > now) {
      return Math.ceil((entry.lockedUntil - now) / 1000)
    }

    // 锁定已过期，清理过期窗口记录；若已无失败记录则释放内存
    const cutoff = now - this.windowMs
    entry.failures = entry.failures.filter((ts) => ts > cutoff)
    entry.lockedUntil = 0
    if (entry.failures.length === 0) {
      this.buckets.delete(key)
    }
    return 0
  }

  /**
   * 记录一次登录失败；若达到阈值则立即进入锁定期。
   * 返回本次失败后触发的锁定秒数（未锁定返回 0）。
   */
  recordFailure(key: string, now = Date.now()): number {
    const cutoff = now - this.windowMs
    const entry = this.buckets.get(key) ?? { failures: [], lockedUntil: 0 }
    entry.failures = entry.failures.filter((ts) => ts > cutoff)
    entry.failures.push(now)

    if (entry.failures.length >= this.maxFailures) {
      entry.lockedUntil = now + this.lockMs
      this.buckets.set(key, entry)
      return Math.ceil(this.lockMs / 1000)
    }

    this.buckets.set(key, entry)
    return 0
  }

  /** 登录成功后清空对应键的失败计数 */
  recordSuccess(key: string): void {
    this.buckets.delete(key)
  }
}
