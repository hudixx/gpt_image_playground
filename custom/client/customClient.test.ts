// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentDbName, setDbNameSuffix } from '../../src/lib/idb'
import {
  clearLegacyLocalConfig,
  extractLegacyLocalServerConfig,
  getLocalTransientKey,
  mergePersistedEnvelope,
  splitPersistedEnvelope,
  UPSTREAM_PERSIST_KEY,
} from './configPartition'
import { CustomRemoteStorageController } from './remoteStorage'

describe('自托管前端配置切分、旧缓存迁移与内存远程适配器', () => {
  beforeEach(() => {
    window.localStorage.clear()
    setDbNameSuffix(null)
    vi.restoreAllMocks()
  })

  afterEach(() => {
    setDbNameSuffix(null)
    delete (globalThis as Record<string, unknown>).__gptImageCustomWebStorage
  })

  it('精确切分纯配置子集与本机瞬态状态，合并时以服务端纯配置为准', () => {
    const raw = JSON.stringify({
      version: 3,
      state: {
        settings: { apiKey: 'sk-secret', language: 'zh-CN', colorMode: 'dark' },
        params: { size: '1024x1024' },
        syncConfig: { enabled: true },
        dismissedPresetProfileIds: ['p1'],
        appMode: 'agent',
        activeAgentConversationId: 'conv-local-1',
        prompt: 'draft text',
        favoriteCollections: [{ id: 'fav-1', name: '默认' }],
      },
    })

    const split = splitPersistedEnvelope(raw)
    expect(split).not.toBeNull()
    expect(Object.keys(split!.serverConfig).sort()).toEqual([
      'dismissedPresetProfileIds',
      'params',
      'settings',
      'syncConfig',
    ])
    expect(Object.keys(split!.localTransient).sort()).toEqual([
      'activeAgentConversationId',
      'appMode',
      'favoriteCollections',
      'prompt',
    ])

    // 即使本机瞬态对象里意外出现 settings，merge 时也会被剔除并由服务端配置覆盖
    const mergedRaw = mergePersistedEnvelope(
      { settings: { apiKey: 'sk-from-server' } },
      { appMode: 'agent', settings: { apiKey: 'sk-stale-local' } },
    )
    const merged = JSON.parse(mergedRaw!) as { state: Record<string, unknown>; version: number }
    expect(merged.version).toBe(3)
    expect(merged.state.appMode).toBe('agent')
    expect((merged.state.settings as { apiKey: string }).apiKey).toBe('sk-from-server')
  })

  it('正确探测并清理老用户浏览器 localStorage 明文旧配置', () => {
    window.localStorage.setItem(
      UPSTREAM_PERSIST_KEY,
      JSON.stringify({
        version: 3,
        state: {
          settings: { profiles: [{ id: '1', apiKey: 'sk-legacy' }] },
          prompt: 'old prompt',
        },
      }),
    )

    const legacy = extractLegacyLocalServerConfig()
    expect(legacy).not.toBeNull()
    expect(legacy!.profileCount).toBe(1)
    expect(legacy!.hasApiKey).toBe(true)
    expect('prompt' in legacy!.serverConfig).toBe(false)

    clearLegacyLocalConfig()
    expect(window.localStorage.getItem(UPSTREAM_PERSIST_KEY)).toBeNull()
  })

  it('按登录用户动态隔离 IndexedDB 库名并在退出时恢复原版默认库名', () => {
    expect(getCurrentDbName()).toBe('gpt-image-playground')
    setDbNameSuffix('user-alice-1')
    expect(getCurrentDbName()).toBe('gpt-image-playground:user-alice-1')
    setDbNameSuffix(null)
    expect(getCurrentDbName()).toBe('gpt-image-playground')
  })

  it('运行时敏感配置不落盘 localStorage，仅瞬态变化不触发服务端写回，且正确处理 409 冲突', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, revision: 'rev-2', updatedAt: '2026-01-01T00:00:00Z' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const controller = new CustomRemoteStorageController('uid-1', {
      exists: true,
      revision: 'rev-1',
      updatedAt: '2026-01-01T00:00:00Z',
      data: { settings: { apiKey: 'sk-init', colorMode: 'dark' } },
    })
    const adapter = controller.createAdapter()

    // 1. 仅更新本机瞬态状态（草稿），不应触发服务端 PUT 请求，且 localStorage 中不含 apiKey
    adapter.setItem(
      UPSTREAM_PERSIST_KEY,
      JSON.stringify({
        version: 3,
        state: {
          settings: { apiKey: 'sk-init', colorMode: 'dark' },
          prompt: 'hello draft',
        },
      }),
    )
    await controller.flush()
    expect(fetchMock).not.toHaveBeenCalled()

    const localOnlyRaw = window.localStorage.getItem(getLocalTransientKey('uid-1')) ?? ''
    expect(localOnlyRaw).toContain('hello draft')
    expect(localOnlyRaw).not.toContain('sk-init')
    expect(window.localStorage.getItem(UPSTREAM_PERSIST_KEY)).toBeNull()

    // 2. 更新纯配置字段，flush 时携带 baseRevision=rev-1 同步到服务端
    adapter.setItem(
      UPSTREAM_PERSIST_KEY,
      JSON.stringify({
        version: 3,
        state: {
          settings: { apiKey: 'sk-updated', colorMode: 'light' },
          prompt: 'hello draft',
        },
      }),
    )
    const ok = await controller.flush()
    expect(ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().revision).toBe('rev-2')
    expect(controller.getSnapshot().status).toBe('saved')

    // 3. 模拟下次保存遭遇服务端 409 版本冲突
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'CONFIG_CONFLICT',
          message: 'conflict',
          current: { exists: true, revision: 'rev-3', updatedAt: '2026-01-02T00:00:00Z', data: { settings: { apiKey: 'sk-remote' } } },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    adapter.setItem(
      UPSTREAM_PERSIST_KEY,
      JSON.stringify({
        version: 3,
        state: { settings: { apiKey: 'sk-local-conflict' } },
      }),
    )
    const conflictOk = await controller.flush()
    expect(conflictOk).toBe(false)
    expect(controller.getSnapshot().status).toBe('conflict')
    expect(controller.getSnapshot().conflictRemote?.revision).toBe('rev-3')

    controller.dispose()
  })
})
