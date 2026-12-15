import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

/**
 * 将独立认证后端与运维 CLI 打包为零第三方运行时依赖的 ESM 单文件，
 * 输出至 dist-server/，便于非 Docker 服务器直接配合 Node.js 20+ 运行。
 */
async function main() {
  const outDir = resolve('dist-server')
  await mkdir(outDir, { recursive: true })

  await Promise.all([
    build({
      entryPoints: [resolve('custom/server/index.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      outfile: resolve(outDir, 'custom-server.mjs'),
    }),
    build({
      entryPoints: [resolve('custom/server/cli.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      outfile: resolve(outDir, 'custom-cli.mjs'),
    }),
  ])

  console.log('[build-server] 已生成发布产物：dist-server/custom-server.mjs、dist-server/custom-cli.mjs')
}

void main().catch((err) => {
  console.error('[build-server] 打包失败：', err)
  process.exit(1)
})
