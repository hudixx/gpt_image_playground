/// <reference types="vitest/config" />
import { defineConfig, type ConfigEnv } from 'vite'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import baseTailwindConfig from './tailwind.config.js'
import baseConfigFactory from './vite.config'

/**
 * 自托管多用户模式的独立 Vite 配置：
 * - 零修改上游 vite.config.ts 与 tailwind.config.js，自动继承全部上游构建、样式与代理设置
 * - 扩展 Tailwind 扫描范围以覆盖 custom/client/** 中的样式类
 * - 开启 VITE_CUSTOM_AUTH=true 激活登录外壳与服务端 JSON 持久化
 * - 开发期将 /custom-api 代理至本地独立 Node 后端
 */
export default defineConfig(async (env: ConfigEnv) => {
  process.env.VITE_CUSTOM_AUTH = 'true'

  const resolvedBase =
    typeof baseConfigFactory === 'function' ? await baseConfigFactory(env) : await baseConfigFactory

  const backendTarget = process.env.CUSTOM_SERVER_ORIGIN ?? 'http://127.0.0.1:8788'
  const existingProxy = resolvedBase.server?.proxy ?? {}
  const baseContent = Array.isArray(baseTailwindConfig.content) ? baseTailwindConfig.content : []

  return {
    ...resolvedBase,
    css: {
      ...resolvedBase.css,
      postcss: {
        plugins: [
          tailwindcss({
            ...baseTailwindConfig,
            content: [...baseContent, './custom/client/**/*.{ts,tsx}'],
          }),
          autoprefixer(),
        ],
      },
    },
    server: {
      ...resolvedBase.server,
      proxy: {
        ...existingProxy,
        '/custom-api': {
          target: backendTarget,
          changeOrigin: false,
        },
      },
    },
  }
})
