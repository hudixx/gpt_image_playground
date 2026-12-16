import { afterEach, describe, expect, it, vi } from 'vitest'
import { createImageCompressor } from './imageCompression'
import { createTextRequestPreparer } from './prepareTextRequest'

const signal = new AbortController().signal
const image = (size: number) => ({ type: 'input_image', image_url: 'data:image/png;base64,' + 'A'.repeat(size), detail: 'high' })
const user = (...content: unknown[]) => ({ role: 'user', content })

// 让每次导出的大小可控，精确检查编码边界、透明像素和画布释放，不依赖测试机的图像编码器。
function mockCanvas(alpha = 255, sizes = [900]) {
  const bitmap = { width: 3840, height: 2160, close: vi.fn() }
  const decode = vi.fn(async () => bitmap)
  const ctx = { drawImage: vi.fn((_image: unknown, _x: number, _y: number, _w: number, _h: number) => {}), getImageData: () => ({ data: [0, 0, 0, alpha] }) }
  const canvas = {
    width: 0, height: 0, getContext: () => ctx,
    toBlob: vi.fn((done, type) => done(new Blob([new Uint8Array(sizes.shift() ?? 900)], { type }))),
  }
  vi.stubGlobal('document', { createElement: () => canvas })
  vi.stubGlobal('createImageBitmap', decode)
  return { bitmap, decode, canvas, ctx }
}

afterEach(() => vi.unstubAllGlobals())

describe('Agent 文本请求的图片总量', () => {
  it('纯文本、远程链接和恰好 6 MB 的图片直接通过，计入 data URL 前缀', async () => {
    const prepare = createTextRequestPreparer()
    const text = { input: [user({ type: 'input_text', text: 'test' }, { type: 'input_image', image_url: 'https://example.org/a' })] }
    expect(await prepare(text, signal)).toBe(text)
    const limit = { input: [user(image(2_999_980), image(2_999_976))] }
    expect(await prepare(limit, signal)).toBe(limit)
  })

  it('重复图片每次计入，原样保留小图和引用，不修改共享对象', async () => {
    const { decode, bitmap, canvas } = mockCanvas()
    const shared = Object.freeze(image(3_000_000))
    const ref = { type: 'input_text', text: '<ref id="round-2-image-1" />' }
    const small = image(80)
    const body = { input: [user(small, shared, ref, shared)], stream: true }
    const prepare = createTextRequestPreparer()
    const next = await prepare(body, signal)
    expect(next).not.toBe(body)
    expect(JSON.stringify(next).length).toBeLessThan(6_000_000)
    expect(JSON.stringify(next)).toContain('data:image/jpeg;base64,')
    expect(JSON.stringify(next)).toContain(small.image_url)
    expect(JSON.stringify(next)).toContain(JSON.stringify(ref))
    expect(shared.image_url.length).toBe(3_000_022)
    expect(bitmap.close).toHaveBeenCalled()
    expect(canvas.width).toBe(0)
    await prepare(body, signal)
    expect(decode).toHaveBeenCalledTimes(1)
    await createTextRequestPreparer()(body, signal)
    expect(decode).toHaveBeenCalledTimes(2)
  })
})

describe('图片压缩与编辑保护', () => {
  it('优先保留本轮输入和明确引用，历史图让出额度，保留续写消息与引用顺序', async () => {
    const { canvas } = mockCanvas(255, [720_000, 1_400_000])
    const old = image(3_000_000)
    const mentioned = { ...image(0), image_url: 'data:image/jpeg;base64,' + 'B'.repeat(3_000_000) }
    const current = { ...image(0), image_url: 'data:image/png;base64,' + 'C'.repeat(3_000_000) }
    const text = (text: string) => ({ type: 'input_text', text })
    const ref = text('<ref id="round-0-image-1" />')
    const body = { input: [user(text('old'), old), user(mentioned, ref), user(text('use ' + ref.text), current),
      user(text('[System] The app has saved your generated outputs and is continuing the same Agent turn.'))] }
    const next = await createTextRequestPreparer()(body, signal) as typeof body
    const sizes = next.input.flatMap((msg) => msg.content).filter((part) => (part as typeof old).image_url)
      .map((part) => (part as typeof old).image_url.length)
    expect(sizes[0]).toBeLessThan(sizes[1])
    expect(sizes[1]).toBeLessThan(sizes[2])
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(6_000_000)
    expect(next.input[1].content[1]).toBe(ref)
    expect(canvas.toBlob).toHaveBeenCalled()
  })

  it('透明图保持 PNG，从原位图缩小并保留 Gemini 签名和工具反馈', async () => {
    const { canvas, ctx } = mockCanvas(254, [8_000_000, 1_000_000])
    const part = { inlineData: { data: 'A'.repeat(6_000_004), mimeType: 'image/webp' }, thoughtSignature: 'sig' }
    const tool = { functionResponse: { name: 'generate_image' } }
    const body = { contents: [{ role: 'user', parts: [tool, part] }] }
    const next = await createTextRequestPreparer()(body, signal) as typeof body
    const [feedback, output] = next.contents[0].parts
    expect(feedback).toBe(tool)
    expect(output).toMatchObject({ inlineData: { mimeType: 'image/png' }, thoughtSignature: 'sig' })
    expect((output as typeof part).inlineData.data.length).toBe(1_333_336)
    expect(part.inlineData.mimeType).toBe('image/webp')
    expect(canvas.toBlob.mock.calls.map((args) => args[1])).toEqual(['image/png', 'image/png'])
    const [, , , width, height] = ctx.drawImage.mock.calls[1]
    expect(width).toBeLessThan(3840)
    expect(width / height).toBeCloseTo(16 / 9, 2)
  })

  it('遮罩和首张底图不动，其他图片共用剩余额度', async () => {
    mockCanvas()
    const target = image(2_000_000)
    const tools = [{ input_image_mask: { image_url: image(1_000_000).image_url } }]
    const body = { input: [user(target), user(image(3_000_000))], tools }
    const next = await createTextRequestPreparer()(body, signal) as typeof body
    expect(next.tools).toBe(tools)
    expect(next.input[0].content[0]).toEqual(target)
    expect((next.input[1].content[0] as typeof target).image_url.length).toBeLessThan(3_000_000)
  })

  it('拒绝把动画压成单帧，禁止超限回退', async () => {
    const { decode } = mockCanvas()
    const animated = { ...image(0), image_url: 'data:image/png;base64,iVBORw0KGgoAAAAIYWNUTAAA' + 'A'.repeat(6_000_000) }
    await expect(createTextRequestPreparer()({ input: [user(animated)] }, signal)).rejects.toThrow(/静态/)
    await expect(createTextRequestPreparer()({ input: [user({ ...animated, image_url: animated.image_url.replace('png', 'svg+xml') })] }, signal)).rejects.toThrow(/静态/)
    expect(decode).not.toHaveBeenCalled()
  })

  it('取消解码释放位图，后续请求可以继续压缩', async () => {
    const { decode, bitmap } = mockCanvas()
    const controller = new AbortController()
    decode.mockImplementationOnce(async () => {
      controller.abort()
      return bitmap
    })
    const prepare = createTextRequestPreparer()
    const body = { input: [user(image(6_000_000))] }
    await expect(prepare(body, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(bitmap.close).toHaveBeenCalledTimes(1)
    await expect(prepare(body, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await prepare(body, signal)
    expect(decode).toHaveBeenCalledTimes(2)
  })
})

it('正文和标题排队时可立即取消，不必等待正在进行的解码', async () => {
  const { decode, bitmap } = mockCanvas()
  let finish!: (value: typeof bitmap) => void
  decode.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  const prepare = createTextRequestPreparer()
  const body = { input: [user(image(6_000_000))] }
  const active = prepare(body, signal)
  await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(1))
  const controller = new AbortController()
  const queued = prepare(body, controller.signal)
  controller.abort()
  try {
    const status = await Promise.race([
      queued.catch((err) => err.name),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 100)),
    ])
    expect(status).toBe('AbortError')
  } finally {
    finish(bitmap)
    await active
  }
  expect(decode).toHaveBeenCalledTimes(1)
})

it('缓存按最近使用的顺序淘汰，紧额度副本不会覆盖原分辨率结果', async () => {
  const { decode } = mockCanvas(255, [3000, 3000, 900])
  const compress = createImageCompressor()
  const source = btoa('original')
  const original = await compress(source, 6000, signal)
  const scaled = await compress(source, 2000, signal)
  expect(scaled.url.length).toBeLessThan(original.url.length)
  expect((await compress(source, 6000, signal)).url).toBe(original.url)
  expect((await compress(source, 2000, signal)).cached).toBe(true)
  expect(decode).toHaveBeenCalledTimes(2)
  for (let i = 0; i < 31; i++) await compress(btoa(String(i)), 6000, signal)
  expect((await compress(source, 2000, signal)).cached).toBe(true)
  expect((await compress(source, 6000, signal)).cached).toBe(false)
})
