import { canvasToBlob } from '../../../src/lib/canvasImage'
import { base64ToBytes, blobToDataUrl } from '../../../src/lib/dataUrl'
import { throwIfAborted } from '../../../src/lib/serverSentEvents'
import { sha256HexAsync } from '../../../src/lib/syncCrypto'
import { resolveCustomLocale, tCustom } from '../i18n'

// 可直接展示的限制提示与浏览器底层解码异常分开处理。
export class ImageCompressionError extends Error {}

// PNG 的动画控制块位于首个 IDAT 之前。按块跳过内容，避免把压缩像素中的同名字节当作标记。
function isAnimated(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 12) return false
  if (view.getUint32(0) === 0x89504e47) {
    for (let pos = 8; pos + 8 <= bytes.length; pos += 12 + view.getUint32(pos)) {
      const type = view.getUint32(pos + 4)
      if (type === 0x6163544c) return true // acTL
      if (type === 0x49444154) break // IDAT
    }
  }
  // 扩展 WebP 的 VP8X 标志字节中，第 1 位表示动画。
  return bytes.length > 20 && view.getUint32(8) === 0x57454250 && view.getUint32(12) === 0x56503858 && (bytes[20] & 2) !== 0
}

/** 缓存只保存压缩结果和内容摘要，避免大图原文作为键一直驻留内存。每次登录独立创建。 */
export function createImageCompressor() {
  const cache = new Map<string, string>()
  let cacheBytes = 0

  return async (data: string, budget: number, signal: AbortSignal) => {
    const bytes = base64ToBytes(data)
    const hash = await sha256HexAsync(bytes)
    throwIfAborted(signal)
    // 原分辨率结果只要放得下即可复用。缩放结果按额度隔离，避免低清副本覆盖大图。
    const scaledKey = `${hash}:${budget}`
    for (const key of [hash, scaledKey]) {
      const hit = cache.get(key)
      if (!hit || hit.length > budget) continue
      cache.delete(key)
      cache.set(key, hit)
      return { url: hit, cached: true }
    }
    if (isAnimated(bytes)) throw new ImageCompressionError(tCustom(resolveCustomLocale(), 'agentImageFormat'))

    // base64ToBytes 独立分配普通 Uint8Array，直接交给 Blob 避免额外复制整张原图。
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]))
    const canvas = document.createElement('canvas')
    try {
      throwIfAborted(signal)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('Canvas 2D')
      const longest = Math.max(bitmap.width, bitmap.height)
      let edge = longest
      let transparent = false
      while (edge >= 1) {
        throwIfAborted(signal)
        // 每一档均从原始位图等比绘制，避免重复缩放累积模糊。
        canvas.width = Math.max(1, Math.round(bitmap.width * edge / longest))
        canvas.height = Math.max(1, Math.round(bitmap.height * edge / longest))
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        if (edge === longest) {
          // 逐条带检查原图，既能发现单个半透明像素，也无需再分配整幅 4K 的 RGBA 数组。
          for (let y = 0; y < canvas.height && !transparent; y += 128) {
            const pixels = ctx.getImageData(0, y, canvas.width, Math.min(128, canvas.height - y)).data
            for (let i = 3; i < pixels.length; i += 4) {
              if (pixels[i] < 255) {
                transparent = true
                break
              }
            }
          }
        }
        const quality = edge === longest ? 0.92 : edge >= 2560 ? 0.90 : edge >= 2048 ? 0.88
          : edge >= 1600 ? 0.85 : edge >= 1280 ? 0.82 : edge >= 1024 ? 0.78 : 0.75
        const blob = await canvasToBlob(canvas, transparent ? 'image/png' : 'image/jpeg', quality)
        throwIfAborted(signal)
        // 失败档只计算 Base64 精确长度，避免创建多份大字符串。
        const size = `data:${blob.type};base64,`.length + 4 * Math.ceil(blob.size / 3)
        if (size <= budget) {
          const url = await blobToDataUrl(blob)
          throwIfAborted(signal)
          const key = edge === longest ? hash : scaledKey
          cache.set(key, url)
          cacheBytes += url.length
          while (cache.size > 32 || cacheBytes > 32_000_000) {
            const oldest = cache.keys().next().value!
            cacheBytes -= cache.get(oldest)!.length
            cache.delete(oldest)
          }
          return { url, cached: false }
        }
        // 编码体积大致随面积变化，按实测比例跳过明显过大的档位，保证每次至少缩小一成。
        if (edge === 1) break
        edge = Math.max(1, Math.floor(edge * Math.min(0.9, Math.sqrt(budget / size) * 0.96)))
      }
      throw new ImageCompressionError(tCustom(resolveCustomLocale(), 'agentImageBudget'))
    } finally {
      bitmap.close()
      canvas.width = canvas.height = 0
    }
  }
}
