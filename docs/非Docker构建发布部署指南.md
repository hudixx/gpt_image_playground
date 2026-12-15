# 非 Docker 构建发布与服务器部署指南

本文档面向习惯通过 `npm run build` 打包产物再手动部署到服务器（如 Linux + Nginx）的发布方式，说明如何构建、上传、启动常驻后端、配置 Nginx 以及日常升级维护。

---

## 一、与原版纯静态发布的区别

原版只需把 `npm run build` 生成的 `dist/` 交给 Nginx 静态托管即可。启用多用户登录与服务端 JSON 配置文件后，浏览器无法直接读写服务器文件，因此服务器由三部分协作：

| 组成部分 | 来源命令 | 服务器目录 | 作用 |
| --- | --- | --- | --- |
| **前端静态文件** | `npm run build:custom` → `dist/` | `/opt/webApp/gpt_image_playground/dist` | 包含登录外壳、配置同步适配器与主界面 |
| **轻量后端与 CLI** | `npm run build:custom:server` → `dist-server/` | `/opt/webApp/gpt_image_playground/dist-server` | 零依赖单文件 `.mjs`，负责登录鉴权与 JSON 读写 |
| **独立数据目录** | 首次运行自动创建 | `/opt/webApp/gpt_image_playground/data` | 存放用户清单、会话与各用户 JSON 配置（**严禁暴露给 Nginx**） |

> **关键提示**：必须使用 `npm run build:custom`（或一键命令 `npm run build:custom:all`），**不要**使用原版 `npm run build`。原版构建默认关闭登录开关，会自动裁剪掉登录外壳与自定义样式。

---

## 二、本地一键构建发布产物

在本地仓库根目录执行：

```powershell
# 一键构建前端 dist/ 与后端 dist-server/
npm run build:custom:all
```

也可以分开执行：

```powershell
# 仅构建带登录外壳的前端静态文件 -> dist/
npm run build:custom

# 仅打包零依赖后端与运维 CLI -> dist-server/custom-server.mjs、dist-server/custom-cli.mjs
npm run build:custom:server
```

> 如果此前在构建前需要传入上游原生环境变量（如 `VITE_DEFAULT_API_URL`、`VITE_API_PROXY_AVAILABLE`），直接和以前一样写在 `.env` 或构建前环境变量中即可，`vite.custom.config.ts` 会完整继承。

构建完成后会得到两个目录：
- `dist/`：前端静态资源
- `dist-server/`：包含 `custom-server.mjs`（后端服务）与 `custom-cli.mjs`（运维 CLI），**服务器无需 `npm install` 任何依赖**

---

## 三、服务器首次部署步骤

### 1. 服务器前置要求

- **Node.js 20 或以上**（`node -v` 确认）
- **Nginx**（包含默认的 `ngx_http_auth_request_module`，主流发行版官方包均默认内置）

### 2. 创建目录并设置权限

在服务器上执行：

```bash
# 一次创建三个同级目录
sudo mkdir -p /opt/webApp/gpt_image_playground/dist
sudo mkdir -p /opt/webApp/gpt_image_playground/dist-server
sudo mkdir -p /opt/webApp/gpt_image_playground/data

# 收紧数据目录权限（存放明文 JSON 配置与用户清单，仅允许后端运行用户访问）
sudo chmod 700 /opt/webApp/gpt_image_playground/data
```

> 三个目录位于同一父目录 `/opt/webApp/gpt_image_playground/` 下非常整洁，但务必保证 Nginx 的 `root` 精确指向 `/opt/webApp/gpt_image_playground/dist`，**切勿指向父目录**，否则 `data/` 与 `dist-server/` 会被暴露。

### 3. 上传构建产物

通过 `scp`、`rsync`、宝塔面板或 SFTP 上传：
- 本地 `dist/*` → 服务器 `/opt/webApp/gpt_image_playground/dist/`
- 本地 `dist-server/*` → 服务器 `/opt/webApp/gpt_image_playground/dist-server/`

示例（本地 PowerShell / Git Bash）：

```bash
scp -r dist/* user@your-server:/opt/webApp/gpt_image_playground/dist/
scp -r dist-server/* user@your-server:/opt/webApp/gpt_image_playground/dist-server/
```

### 4. 初始化管理员账号

在服务器上使用 CLI 创建首位管理员（密码至少 6 位，生产环境请使用强密码）：

```bash
CUSTOM_DATA_DIR=/opt/webApp/gpt_image_playground/data \
  node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs add admin '请替换为强密码' --admin
```

验证用户已创建：

```bash
CUSTOM_DATA_DIR=/opt/webApp/gpt_image_playground/data \
  node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs list
```

### 5. 启动常驻后端服务（二选一）

后端默认监听 `127.0.0.1:8788`，仅接受本机 Nginx 转发，**不要直接向公网开放 8788 端口**。

#### 方式 A：使用 `systemd`（推荐，Linux 原生开机自启）

创建服务文件 `/etc/systemd/system/gpt-img.service`：

```ini
[Unit]
Description=GPT Image Playground Custom Auth & JSON Config Server (gpt-img)
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/webApp/gpt_image_playground/dist-server
ExecStart=/www/server/nvm/versions/node/v22.18.0/bin/node /opt/webApp/gpt_image_playground/dist-server/custom-server.mjs
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=CUSTOM_SERVER_HOST=127.0.0.1
Environment=CUSTOM_SERVER_PORT=8788
Environment=CUSTOM_DATA_DIR=/opt/webApp/gpt_image_playground/data
Environment=CUSTOM_SESSION_TTL_DAYS=7
Environment=CUSTOM_TRUST_PROXY=true

[Install]
WantedBy=multi-user.target
```

> 若服务器 `node` 不在 `/usr/bin/node`（如使用 nvm 安装），请先运行 `which node` 确认路径后替换 `ExecStart`。

启用并启动服务：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now gpt-img
sudo systemctl status gpt-img
```

查看运行日志：

```bash
journalctl -u gpt-img -f
```

#### 方式 B：使用 `pm2`

```bash
CUSTOM_DATA_DIR=/opt/webApp/gpt_image_playground/data \
CUSTOM_SERVER_HOST=127.0.0.1 \
CUSTOM_SERVER_PORT=8788 \
CUSTOM_SESSION_TTL_DAYS=7 \
CUSTOM_TRUST_PROXY=true \
  pm2 start /opt/webApp/gpt_image_playground/dist-server/custom-server.mjs --name gpt-img

pm2 save
```

### 6. 配置 Nginx（监听 82 端口）

在 Nginx 站点配置 `/opt/nginx/82-gpt_image.conf`（确认主配置已 `include /opt/nginx/*.conf;`）中写入如下模板，通过 `http://<服务器IP或域名>:82` 访问页面（如需启用 `/api-proxy/` 取消注释即可）：

```nginx
server {
    listen 82;
    server_name _;

    root /opt/webApp/gpt_image_playground/dist;
    index index.html;
    client_max_body_size 600m;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    gzip on;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript image/svg+xml font/ttf;
    gzip_min_length 256;

    # 静态构建产物长缓存
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # 1. 登录与 JSON 配置接口（必须位于 location / 之前）
    location /custom-api/ {
        proxy_pass http://127.0.0.1:8788;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        add_header Cache-Control "no-store" always;
    }

    # 2. 内部登录态鉴权端点（用于保护 /api-proxy/）
    location = /_custom_auth_verify {
        internal;
        proxy_pass http://127.0.0.1:8788/custom-api/auth/verify;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Cookie $http_cookie;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # 3. 可选：如果启用了上游 /api-proxy/，必须加上 auth_request 防止未登录蹭代理
    # location /api-proxy/ {
    #     auth_request /_custom_auth_verify;
    #     limit_except GET POST OPTIONS {
    #         deny all;
    #     }
    #     proxy_pass https://api.openai.com/v1/;
    #     proxy_http_version 1.1;
    #     proxy_ssl_server_name on;
    #     proxy_ssl_name $proxy_host;
    #     proxy_set_header Host $proxy_host;
    #     proxy_set_header X-Real-IP $remote_addr;
    #     proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    #     proxy_set_header X-Forwarded-Proto $scheme;
    #     proxy_buffering off;
    #     proxy_request_buffering off;
    # }

    # 4. SPA 回退路由
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

检查配置并重载 Nginx（同时确认服务器防火墙及云安全组已放行 `82` 端口，并**保持 `8788` 端口不对外放行**）：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

> 说明：上面模板使用 HTTP `82` 端口，`X-Forwarded-Proto $scheme` 会自动传递 `http`，浏览器可正常保存会话 Cookie；如果未来改为 HTTPS，加上 `ssl` 与证书配置后 `$scheme` 会自动变为 `https` 并启用 `Secure` Cookie。

### 7. 上线连通性自检

在服务器上执行以下三条命令验证：

```bash
# 1. 检查后端直连健康状态，应返回 {"ok":true}
curl -s http://127.0.0.1:8788/custom-api/health

# 2. 检查通过 Nginx 82 端口转发是否正常，应返回 {"ok":true}
curl -s http://127.0.0.1:82/custom-api/health

# 3. 检查未登录时鉴权接口应返回 401
curl -i -s http://127.0.0.1:82/custom-api/auth/verify | head -n 1
```

随后在浏览器打开 `http://<服务器IP或域名>:82`：
1. 应直接进入登录页，用刚才创建的 `admin` 登录。
2. 登录后在「设置」修改任意配置，检查服务器 `/opt/webApp/gpt_image_playground/data/configs/admin.json` 是否已自动生成并包含最新配置。
3. 通过右下角悬浮胶囊 →「用户管理」可继续新增或管理其他用户。

---

## 四、后续版本更新发版流程

每次本地更新代码或合并上游开源仓库 `origin` 后，按以下 4 步发布（**不会影响已保存的用户与 JSON 配置**）：

1. 本地核验与打包：
   ```powershell
   npm run test:custom
   npm run build:custom:all
   ```
2. 覆盖上传前端静态目录 `dist/*` 到 `/opt/webApp/gpt_image_playground/dist/`（建议先清空旧 `/opt/webApp/gpt_image_playground/dist/assets/` 再拷贝，避免积压历史哈希文件）。
3. 若后端代码有更新，覆盖上传 `dist-server/*` 到 `/opt/webApp/gpt_image_playground/dist-server/` 并重启后端进程：
   ```bash
   # systemd
   sudo systemctl restart gpt-img

   # 或 pm2
   pm2 restart gpt-img
   ```
4. `/opt/webApp/gpt_image_playground/data/` 保持原样不动，所有用户的账号、有效登录会话与 JSON 配置文件会自动沿用。

---

## 五、日常运维与数据备份

### 1. 数据目录结构

```text
/opt/webApp/gpt_image_playground/data/
├── users.json                       # 用户清单（含 scrypt 密码哈希、角色与启用状态）
├── sessions.json                    # 服务端登录会话记录
├── configs/
│   ├── admin.json                   # admin 用户的明文 JSON 配置文件
│   └── alice.json                   # alice 用户的明文 JSON 配置文件
└── archived/
    └── bob-2026-12-14T08-00-00Z.json # 删除用户时自动归档保留的配置备份
```

### 2. 常用运维 CLI 命令

```bash
export CUSTOM_DATA_DIR=/opt/webApp/gpt_image_playground/data

# 查看全部用户
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs list

# 新增普通用户 / 管理员
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs add alice '强密码'
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs add ops '强密码' --admin

# 重置密码（会立即吊销该用户所有在线会话，适用于忘记管理员密码）
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs reset-password admin '新强密码'

# 停用 / 启用 / 删除用户（删除会自动归档配置文件到 archived/）
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs disable alice
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs enable alice
node /opt/webApp/gpt_image_playground/dist-server/custom-cli.mjs delete alice
```

### 3. 直接手工编辑用户 JSON 配置文件

可以直接用文本编辑器修改 `/opt/webApp/gpt_image_playground/data/configs/<username>.json`：
- 网页刷新（或点击悬浮胶囊 →「重新加载服务端配置」）即可生效。
- 若浏览器旧标签页在未刷新时触发保存，服务端会通过版本乐观锁返回 `409`，前端弹窗提示选择「重新加载服务端最新配置」或「强制覆盖」，不会静默覆盖你刚手改的内容。
- 若手工编辑不小心写错 JSON 语法，服务端会返回 `422` 并拒绝写入，保护原文件不被清空，修复语法后刷新即可恢复。

### 4. 备份建议

定期打包备份 `/opt/webApp/gpt_image_playground/data/` 即可完整备份所有账号与用户配置。因其中包含明文 API Key，请妥善保护备份文件权限并避免上传到公开存储。

---

## 六、上线注意事项与常见问题排查

1. **登录成功但一刷新页面又退回登录页**
   - 原因通常是 HTTPS 标志与实际协议不匹配：例如你在纯 HTTP 环境测试，却在 Nginx 中把 `X-Forwarded-Proto` 写死成了 `https`（导致后端签发了 `Secure` Cookie，而 HTTP 页面浏览器会丢弃 `Secure` Cookie）。
   - 解决：生产环境启用 HTTPS，并保持 `proxy_set_header X-Forwarded-Proto $scheme;`；纯 HTTP 内网测试时确保 `$scheme` 为 `http`（或前端直接同源访问 HTTP）。

2. **打开页面一直报错或控制台提示接口返回了 HTML（`Unexpected token '<'`）**
   - 原因：Nginx 里的 `location /custom-api/` 缺失或没有生效，请求被 `location / { try_files ... /index.html; }` 拦截返回了 `index.html`。
   - 解决：检查 Nginx 配置是否包含 `location /custom-api/` 并已执行 `nginx -t && systemctl reload nginx`。

3. **部署后打开网页直接进了主界面，没有登录页**
   - 原因：误用了原版 `npm run build`，导致未开启 `VITE_CUSTOM_AUTH=true`。
   - 解决：改用 `npm run build:custom:all` 重新构建并覆盖 `dist/`，浏览器强制刷新一次（清除旧版 Service Worker 缓存）。

4. **千万不要把 Nginx `root` 设成父目录，也不要把数据放进 `dist/`**
   - Nginx `root` 必须精确指向 `/opt/webApp/gpt_image_playground/dist`，绝不能设成 `/opt/webApp/gpt_image_playground`，也不要把 `CUSTOM_DATA_DIR` 放进 `dist/` 内，否则 `data/configs/*.json` 与 `data/users.json` 会被 Nginx 当成普通静态文件直接下载。

5. **合并上游开源仓库（`origin`）后的检查清单**
   - 正常合并上游后，仅需核对 3 个极小挂钩点：[src/main.tsx](../src/main.tsx)、[src/store/state.ts](../src/store/state.ts)、[src/lib/idb.ts](../src/lib/idb.ts)。
   - 确认无冲突后运行 `npm run test:custom` 与 `npm run build:custom:all` 即可发布。
