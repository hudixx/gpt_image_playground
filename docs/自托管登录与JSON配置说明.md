# 自托管登录与 JSON 配置文件说明

本扩展在保持与上游开源仓库物理隔离的前提下，为自托管 Web 部署提供多用户登录认证与服务端 JSON 配置文件持久化能力。相关领域术语见 [GLOSSARY.md](../GLOSSARY.md)，架构权衡见 `docs/adr/`。

## 目录与数据布局

默认数据目录为 `./custom-data`（容器内为 `/data`，可通过 `CUSTOM_DATA_DIR` 覆盖）：

```text
custom-data/
├── users.json                     # 受控用户清单（用户名、scrypt 密码哈希、角色、启用状态）
├── sessions.json                  # 服务端登录会话记录
├── configs/
│   └── <username>.json            # 每个用户独立的明文 JSON 配置档案（支持手工查看与编辑）
└── archived/
    └── <username>-<timestamp>.json # 删除用户时自动归档保留的配置备份
```

## 本地开发运行

1. 启动独立轻量认证与配置后端（默认监听 `127.0.0.1:8788`）：

```bash
CUSTOM_ADMIN_USERNAME=admin CUSTOM_ADMIN_PASSWORD=your-password npm run server:custom
```

2. 另开终端启动带登录外壳的前端开发服务器（自动代理 `/custom-api` 到本地后端）：

```bash
npm run dev:custom
```

3. 运行原版（无登录、纯浏览器模式）或上游测试与客户端构建完全不受影响：

```bash
npm run dev
npm run build
npm test
```

## 运维命令行（CLI）

在无浏览器或忘记管理员密码时，可通过运维 CLI 直接管理用户清单：

```bash
# 查看全部用户
npm run user:custom -- list

# 新增普通用户或管理员
npm run user:custom -- add alice strong-pass
npm run user:custom -- add boss strong-pass --admin

# 重置密码（会立即吊销该用户全部在线会话）
npm run user:custom -- reset-password alice new-pass

# 启用 / 停用 / 调整角色 / 删除（删除时自动归档配置文件）
npm run user:custom -- disable alice
npm run user:custom -- enable alice
npm run user:custom -- set-role alice admin
npm run user:custom -- delete alice
```

容器内可直接执行：

```bash
docker exec -it gpt-image-playground-custom node /opt/custom-cli.mjs list
```

## Docker 单容器部署

修改 `docker-compose.custom.yml` 中的初始管理员密码后执行：

```bash
docker compose -f docker-compose.custom.yml up -d --build
```

- `/custom-api/*` 由容器内 Nginx 转发至本地 Node 后端。
- 若启用 `ENABLE_API_PROXY=true`，`/api-proxy/*` 会通过 Nginx `auth_request` 强制校验登录态，未登录请求直接返回 `401`。
- 宿主机应妥善保护挂载目录 `./custom-data` 的读写权限。
