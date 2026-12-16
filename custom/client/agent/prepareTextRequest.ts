import { isRecord } from '../../../src/lib/isRecord'
import { throwIfAborted } from '../../../src/lib/serverSentEvents'
import { resolveCustomLocale, tCustom } from '../i18n'
import { createImageCompressor, ImageCompressionError } from './imageCompression'

const LIMIT = 6_000_000

type Body = Record<string, unknown>
type ImageSlot = {
  part: Body
  size: number
  data: string
  mime: string
  turn: number
  ref?: string
  weight: number
}

/** Base64 和标准 data URL 均为 ASCII。非标准内嵌内容按 UTF-8 实际字节计入。 */
function byteLength(value: string) {
  return /[^\x00-\x7f]/.test(value) ? new TextEncoder().encode(value).length : value.length
}

/** 只复制请求中的消息、图片节点，避免写回历史、生成任务或后续图像编辑所用的原始引用。 */
function collectImages(body: Body) {
  const gemini = Array.isArray(body.contents)
  const messages = gemini ? body.contents : body.input
  const field = gemini ? 'parts' : 'content'
  const images: ImageSlot[] = []
  let turn = 0
  let prompt = ''
  const copy = Array.isArray(messages) ? messages.map((msg) => {
    if (!isRecord(msg) || !Array.isArray(msg[field])) return msg
    const parts = msg[field]
    let refs: string[] = []
    const content = parts.map((part, index) => {
      if (!isRecord(part)) return part
      // Gemini 会合并连续 user 消息，按实际提示词划分回合。生成图的说明和续写指令属于同一回合。
      if (msg.role === 'user' && typeof part.text === 'string') {
        const previous = parts[index - 1]
        const generated = (previous?.type === 'input_image' || previous?.inlineData) && /^<ref id="round-\d+-image-\d+"/.test(part.text)
        if (!generated && !part.text.startsWith('<removed_ref ') && !part.text.startsWith('[System] The app has saved your generated outputs')) {
          turn++
          const [text, available = ''] = part.text.split('<available_refs>')
          prompt = text
          refs = Array.from(available.matchAll(/<ref id="(round-\d+-reference-\d+)"/g), (match) => match[1])
        }
        return part
      }
      const inline = part.inlineData
      const url = part.image_url
      const geminiImage = gemini && isRecord(inline) && typeof inline.mimeType === 'string'
        && inline.mimeType.startsWith('image/') && typeof inline.data === 'string'
      if (!geminiImage && (gemini || part.type !== 'input_image' || typeof url !== 'string' || !/^data:/i.test(url))) return part
      const value = (geminiImage ? inline.data : url) as string
      const header = geminiImage ? undefined : /^data:(image\/[\w+.-]+)(?:;[^,]*)?;base64,/i.exec(value)
      const next = parts[index + 1]
      const ref = refs.shift() ?? (typeof next?.text === 'string' ? /^<ref id="(round-\d+-image-\d+)"/.exec(next.text)?.[1] : undefined)
      const target = { ...part }
      images.push({
        part: target, size: byteLength(value), turn, ref, weight: 1,
        mime: geminiImage ? String(inline.mimeType) : header?.[1] ?? '',
        data: header ? value.slice(header[0].length) : value,
      })
      return target
    })
    return { ...msg, [field]: content }
  }) : messages

  // 遮罩对齐第一张底图，两者都保留原始像素和尺寸，且都占用本次请求额度。
  let maskBytes = 0
  let hasMask = false
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    const mask = tool?.input_image_mask?.image_url
    if (typeof mask !== 'string') continue
    hasMask = true
    if (/^data:/i.test(mask)) maskBytes += byteLength(mask)
  }
  for (const image of images) {
    image.weight = image.turn === turn ? 3 : image.ref && prompt.includes(`<ref id="${image.ref}"`) ? 2 : 1
  }
  const total = images.reduce((sum, image) => sum + image.size, maskBytes)
  return { images, total, maskBytes, hasMask, gemini, body: { ...body, [gemini ? 'contents' : 'input']: copy } }
}

/** 登录时注册。正文和标题共享串行队列，避免同时展开多张 4K 位图。 */
export function createTextRequestPreparer() {
  const compress = createImageCompressor()
  let queue = Promise.resolve()
  return async (body: Body, signal: AbortSignal): Promise<Body> => {
    throwIfAborted(signal)
    const request = collectImages(body)
    if (request.total <= LIMIT) return body
    const started = performance.now()
    const locale = resolveCustomLocale()
    let remaining = LIMIT - request.maskBytes
    let hits = 0
    const pending = request.images.filter((image, index) => {
      if (!(index === 0 && request.hasMask) && /^image\/(png|jpeg|jpg|webp)$/i.test(image.mime)) return true
      remaining -= image.size
      return false
    })
    if (remaining <= 0) throw new Error(tCustom(locale, request.hasMask ? 'agentImageMask' : 'agentImageFormat'))

    // 按单位权重所需的空间从小到大处理，先保留小图。每次按实际用量重新分配余额，消息顺序保持不变。
    pending.sort((a, b) => a.size / a.weight - b.size / b.weight)
    let weights = pending.reduce((sum, image) => sum + image.weight, 0)
    while (pending.length && pending[0].size * weights <= remaining * pending[0].weight) {
      const small = pending.shift()!
      remaining -= small.size
      weights -= small.weight
    }
    // 先压历史图，把编码后省下的空间留给明确引用和本轮图片。
    pending.sort((a, b) => a.weight - b.weight)
    for (const image of pending) {
      const budget = Math.floor(remaining * image.weight / weights)
      weights -= image.weight
      if (image.size > budget) {
        // 压缩器使用完整 data URL 计量，Gemini 仅发送逗号后的 Base64。
        const allowance = budget + (request.gemini ? 'data:image/png;base64,'.length : 0)
        if (allowance < 26) throw new Error(tCustom(locale, request.hasMask ? 'agentImageMask' : 'agentImageBudget'))
        const work = queue.then(() => {
          throwIfAborted(signal)
          return compress(image.data, allowance, signal)
        })
        queue = work.then(() => {}, () => {})
        // 浏览器解码本身不能中断。调用方先响应停止或超时，队列仍等位图释放后才启动下一张。
        let stop!: () => void
        const cancelled = new Promise<never>((_, reject) => {
          stop = () => reject(signal.reason)
          signal.addEventListener('abort', stop, { once: true })
        })
        try {
          const { url, cached } = await Promise.race([work, cancelled])
          throwIfAborted(signal)
          if (cached) hits++
          if (request.gemini && isRecord(image.part.inlineData)) {
            const data = url.slice(url.indexOf(',') + 1)
            image.part.inlineData = { ...image.part.inlineData, data, mimeType: url.slice(5, url.indexOf(';')) }
            image.size = data.length
          } else {
            image.part.image_url = url
            image.size = url.length
          }
        } catch (err) {
          throwIfAborted(signal)
          if (err instanceof ImageCompressionError) throw err
          throw new Error(tCustom(locale, 'agentImageDecode'))
        } finally {
          signal.removeEventListener('abort', stop)
        }
      }
      remaining -= image.size
    }
    // 独立复核最终发送字段，防止编码格式或前缀变化导致超限。
    const after = collectImages(request.body).total
    if (after > LIMIT) throw new Error(tCustom(locale, 'agentImageBudget'))
    if (import.meta.env.DEV) console.debug('[Agent] 图片压缩', {
      count: request.images.length, before: request.total, after, hits, ms: Math.round(performance.now() - started),
    })
    return request.body
  }
}
