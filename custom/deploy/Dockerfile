# ---- Build stage ----
FROM --platform=$BUILDPLATFORM node:24-alpine AS build

WORKDIR /app

ENV VITE_DEFAULT_API_URL=__VITE_DEFAULT_API_URL_PLACEHOLDER__
ENV VITE_API_PROXY_AVAILABLE=__VITE_API_PROXY_AVAILABLE_PLACEHOLDER__
ENV VITE_API_PROXY_LOCKED=__VITE_API_PROXY_LOCKED_PLACEHOLDER__
ENV VITE_DOCKER_DEPLOYMENT=__VITE_DOCKER_DEPLOYMENT_PLACEHOLDER__
ENV VITE_DOCKER_LEGACY_API_URL_USED=__VITE_DOCKER_LEGACY_API_URL_USED_PLACEHOLDER__
ENV VITE_SHOW_PRESET_CONFIG_ONLY=__VITE_SHOW_PRESET_CONFIG_ONLY_PLACEHOLDER__
ENV VITE_SHOW_CONFIG_CHANGE_DIALOG=__VITE_SHOW_CONFIG_CHANGE_DIALOG_PLACEHOLDER__
ENV VITE_LOCK_PRESET_CONFIG_PARAMS=__VITE_LOCK_PRESET_CONFIG_PARAMS_PLACEHOLDER__
ENV VITE_PREVENT_PRESET_CONFIG_DELETION=__VITE_PREVENT_PRESET_CONFIG_DELETION_PLACEHOLDER__
ENV VITE_DEFAULT_UI_FONT=__VITE_DEFAULT_UI_FONT_PLACEHOLDER__
ENV VITE_DEFAULT_MONO_FONT=__VITE_DEFAULT_MONO_FONT_PLACEHOLDER__
ENV VITE_BUILTIN_FONT_SOURCE=__VITE_BUILTIN_FONT_SOURCE_PLACEHOLDER__
ENV VITE_CUSTOM_AUTH=true

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build:custom \
  && ./node_modules/.bin/esbuild scripts/embedDefaultConfig.ts --bundle --platform=node --format=esm --outfile=/app/embedDefaultConfig.mjs \
  && ./node_modules/.bin/esbuild custom/server/index.ts --bundle --platform=node --format=esm --target=node20 --outfile=/app/custom-server.mjs \
  && ./node_modules/.bin/esbuild custom/server/cli.ts --bundle --platform=node --format=esm --target=node20 --outfile=/app/custom-cli.mjs

# ---- Production stage ----
FROM nginx:alpine

RUN apk add --no-cache nodejs

COPY --from=build /app/embedDefaultConfig.mjs /opt/embedDefaultConfig.mjs
COPY --from=build /app/custom-server.mjs /opt/custom-server.mjs
COPY --from=build /app/custom-cli.mjs /opt/custom-cli.mjs

# 上游原版运行时环境变量（保持完全兼容）
ENV HOST=0.0.0.0
ENV PORT=80
ENV DEFAULT_API_URL=
ENV API_PROXY_URL=
ENV ENABLE_API_PROXY=false
ENV LOCK_API_PROXY=false
ENV SHOW_PRESET_CONFIG_ONLY=false
ENV SHOW_CONFIG_CHANGE_DIALOG=true
ENV LOCK_PRESET_CONFIG_PARAMS=false
ENV PREVENT_PRESET_CONFIG_DELETION=false
ENV DEFAULT_UI_FONT=
ENV DEFAULT_MONO_FONT=
ENV BUILTIN_FONT_SOURCE=

# 自托管多用户与 JSON 配置服务端环境变量
ENV CUSTOM_SERVER_HOST=127.0.0.1
ENV CUSTOM_SERVER_PORT=8788
ENV CUSTOM_DATA_DIR=/data
ENV CUSTOM_SESSION_TTL_DAYS=7
ENV CUSTOM_TRUST_PROXY=true
ENV CUSTOM_ADMIN_USERNAME=
ENV CUSTOM_ADMIN_PASSWORD=

COPY --from=build /app/dist /usr/share/nginx/html
COPY custom/deploy/nginx.conf /etc/nginx/templates/default.conf.template
# 直接复用上游容器启动脚本，合并上游更新时自动继承
COPY --chmod=755 deploy/migrate-api-env.envsh /docker-entrypoint.d/05-migrate-api-env.envsh
COPY --chmod=755 deploy/inject-api-url.sh /docker-entrypoint.d/40-inject-api-url.sh
COPY --chmod=755 custom/deploy/entrypoint.sh /opt/custom-entrypoint.sh

VOLUME ["/data"]
EXPOSE 80

CMD ["/opt/custom-entrypoint.sh"]
