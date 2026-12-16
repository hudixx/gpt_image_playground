import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../../../src/types'
import { createDefaultOpenAIProfile } from '../../../src/providers/profileConfig'
import { DEFAULT_SETTINGS } from '../../../src/store/settingsSchema'
import { callAgentConversationTitleApi, callAgentResponsesApi } from '../../../src/lib/agentApi'
import { callGeminiAgentApi, callGeminiAgentTitleApi } from '../../../src/lib/geminiAgentApi'
import { registerAgentTextRequestPreparer } from '../../../src/lib/agentTextRequest'
import { createTextRequestPreparer } from './prepareTextRequest'

const profile = createDefaultOpenAIProfile({ apiKey: 'test', apiMode: 'responses', streamImages: false })
const google = { ...profile, provider: 'google', model: 'gemini-3-pro-preview' } as const
const settings = { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' } as const
const url = 'data:image/png;base64,' + 'A'.repeat(6_000_004)
const title = { prompt: 'test', imageDataUrls: [url] }
const input = [{ role: 'user', content: [{ type: 'input_image', image_url: url, detail: 'high' }] }]

afterEach(() => {
  registerAgentTextRequestPreparer(undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('仅注册后处理 OpenAI 和 Gemini 的正文、标题，保持原有协议', async () => {
  const text = '<title>test</title>'
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    candidates: [{ content: { role: 'model', parts: [{ text }] } }],
  }))
  await callAgentConversationTitleApi({ settings, profile, ...title })
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).input[0].content[1].image_url === url).toBe(true)
  fetchMock.mockClear()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() })))
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage: vi.fn(), getImageData: () => ({ data: [0, 0, 0, 255] }) }),
    toBlob: (done: BlobCallback, type: string) => done(new Blob(['abc'], { type })),
  }) })
  registerAgentTextRequestPreparer(createTextRequestPreparer())
  await callAgentResponsesApi({ settings, profile, params: DEFAULT_PARAMS, input })
  await callAgentConversationTitleApi({ settings, profile, ...title })
  await callGeminiAgentApi({ settings, profile: google, input })
  await callGeminiAgentTitleApi({ profile: google, ...title })
  expect(fetchMock).toHaveBeenCalledTimes(4)
  const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
  expect(bodies[0].input[0].content[0]).toEqual({ type: 'input_image', image_url: 'data:image/jpeg;base64,YWJj', detail: 'high' })
  expect(bodies[1].input[0].content[1].image_url).toBe('data:image/jpeg;base64,YWJj')
  expect(bodies[2].contents[0].parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: 'YWJj' })
  expect(bodies[3].contents[0].parts[1].inlineData).toEqual({ mimeType: 'image/jpeg', data: 'YWJj' })
  expect(input[0].content[0].image_url === url).toBe(true)
})

it('超限的遮罩底图及无法解码的图片不会发送到网络', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'))
  registerAgentTextRequestPreparer(createTextRequestPreparer())
  await expect(callAgentResponsesApi({
    settings: DEFAULT_SETTINGS, profile, input, params: DEFAULT_PARAMS, maskDataUrl: 'data:image/png;base64,YWJj',
  })).rejects.toThrow(/遮罩/)
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode failed')))
  await expect(callGeminiAgentTitleApi({ profile: google, ...title })).rejects.toThrow(/图片处理失败/)
  expect(fetchMock).not.toHaveBeenCalled()
})
