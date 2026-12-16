type AgentTextRequestPreparer = (body: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, unknown>>

// 仅在扩展入口注册。未注册时保留原有同步序列化路径，图像模型请求不经过此处。
export let prepareAgentTextRequest: AgentTextRequestPreparer | undefined

export function registerAgentTextRequestPreparer(prepare: AgentTextRequestPreparer | undefined) {
  prepareAgentTextRequest = prepare
}
