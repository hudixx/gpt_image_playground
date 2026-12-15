---
status: accepted
---

# 服务端 JSON 仅托管纯配置子集，工作区数据留终端按用户分库隔离

在多用户自托管 Web 场景下，我们决定服务端用户配置档案（JSON）仅持久化纯配置子集（`settings`、`params`、`syncConfig`、`dismissedPreset*`），而将工作区数据（历史会话、生图任务记录、图片与缩略图）及本机瞬态状态（当前打开会话指针、输入草稿、收藏夹等）留在各自浏览器终端，并通过极小挂钩点将本地 IndexedDB 库名按当前登录用户动态隔离（`gpt-image-playground:<userId>`）。

## Considered Options

- **将整个 `localStorage['gpt-image-playground']` 原样镜像到服务端 JSON**：实现最简单，但其中包含的 `activeAgentConversationId`、`inputImages`、`favoriteCollections` 直接引用本地 IndexedDB 中的记录 ID，跨设备同步后会产生悬空引用，也会让 JSON 文件充满瞬态噪音、不利于手工查看编辑。
- **连同历史记录与图片二进制一并迁入服务端**：需要引入重型对象存储与大文件同步架构，大幅偏离轻量 JSON 配置目标。
- **不改 IndexedDB 库名，假设单浏览器仅单人使用**：同浏览器切换用户时会直接看到上一位用户的历史生图与对话，存在明显串号隐私风险。

## Consequences

- 升级前存在于默认无后缀 IndexedDB 中的旧历史记录不会自动跨库搬运，首次登录检测到旧历史时仅做提示，保留原库数据完整，必要时沿用上游 ZIP 备份导入/导出迁移。
- 浏览器 `localStorage` 仅保留不含敏感密钥的本机瞬态状态与首屏防闪烁缓存（主题色、语言）；纯配置在登录后仅驻留前端内存并与服务端 JSON 双向同步。
