/**
 * 只读探测浏览器中是否存在上游原版无后缀的 IndexedDB（gpt-image-playground）且包含历史数据。
 * 用于首次迁移弹窗给出温和提示，绝不自动搬运或修改旧库数据。
 */

const LEGACY_DB_NAME = 'gpt-image-playground'

/** 安全读取单个 objectStore 的记录数（store 不存在时返回 0） */
function countStore(db: IDBDatabase, storeName: string): Promise<number> {
  if (!db.objectStoreNames.contains(storeName)) return Promise.resolve(0)
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly')
      const req = tx.objectStore(storeName).count()
      req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0)
      req.onerror = () => resolve(0)
    } catch {
      resolve(0)
    }
  })
}

/**
 * 探测原版无后缀 IndexedDB 中是否存在历史任务或 Agent 对话。
 * 优先调用 indexedDB.databases() 确认库确实存在后再打开，避免无故创建空数据库。
 */
export async function detectLegacyIndexedDbHistory(): Promise<{
  hasLegacyHistory: boolean
  taskCount: number
  conversationCount: number
}> {
  if (typeof indexedDB === 'undefined') {
    return { hasLegacyHistory: false, taskCount: 0, conversationCount: 0 }
  }

  // 若浏览器支持 indexedDB.databases()，先检查原版无后缀库是否真实存在
  if (typeof indexedDB.databases === 'function') {
    try {
      const list = await indexedDB.databases()
      const exists = list.some((entry) => entry.name === LEGACY_DB_NAME)
      if (!exists) {
        return { hasLegacyHistory: false, taskCount: 0, conversationCount: 0 }
      }
    } catch {
      return { hasLegacyHistory: false, taskCount: 0, conversationCount: 0 }
    }
  } else {
    // 缺少 databases() 枚举能力的浏览器直接保守跳过，避免 open() 意外新建空库
    return { hasLegacyHistory: false, taskCount: 0, conversationCount: 0 }
  }

  return new Promise((resolve) => {
    let createdOnUpgrade = false
    let req: IDBOpenDBRequest
    try {
      req = indexedDB.open(LEGACY_DB_NAME)
    } catch {
      resolve({ hasLegacyHistory: false, taskCount: 0, conversationCount: 0 })
      return
    }

    req.onupgradeneeded = () => {
      // 如果触发了首次建库说明原本并不存在数据，直接中止事务防止残留空库
      createdOnUpgrade = true
      req.transaction?.abort()
    }

    req.onsuccess = () => {
      const db = req.result
      if (createdOnUpgrade) {
        db.close()
        resolve({ hasLegacyHistory: false, taskCount: 0, conversationCount: 0 })
        return
      }
      Promise.all([countStore(db, 'tasks'), countStore(db, 'agentConversations')])
        .then(([taskCount, conversationCount]) => {
          db.close()
          resolve({
            hasLegacyHistory: taskCount > 0 || conversationCount > 0,
            taskCount,
            conversationCount,
          })
        })
        .catch(() => {
          db.close()
          resolve({ hasLegacyHistory: false, taskCount: 0, conversationCount: 0 })
        })
    }

    req.onerror = () => {
      resolve({ hasLegacyHistory: false, taskCount: 0, conversationCount: 0 })
    }
  })
}
