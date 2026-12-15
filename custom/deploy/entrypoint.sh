#!/bin/sh
set -eu

# 启动单容器内的独立认证与 JSON 配置 Node 后端，并与 Nginx 协同守护
node /opt/custom-server.mjs &
NODE_PID=$!

# 启动前台 Nginx（Nginx 模板与环境变量注入已由官方 /docker-entrypoint.sh 预先执行完成）
nginx -g 'daemon off;' &
NGINX_PID=$!

cleanup() {
    kill -TERM "$NGINX_PID" "$NODE_PID" 2>/dev/null || true
    wait "$NGINX_PID" 2>/dev/null || true
    wait "$NODE_PID" 2>/dev/null || true
}

trap cleanup INT TERM

# 任一关键进程意外退出即触发容器退出，便于编排系统及时重启
while kill -0 "$NODE_PID" 2>/dev/null && kill -0 "$NGINX_PID" 2>/dev/null; do
    sleep 1
done

cleanup
exit 1
