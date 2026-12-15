import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

/**
 * 使用仓库已有 esbuild 将 custom/server/index.ts 打包到临时目录后启动，
 * 避免引入 tsx/ts-node 等额外第三方依赖，兼容所有 Node.js 20+ 版本。
 */
async function main() {
  const outDir = resolve('node_modules/.tmp/custom-server')
  await mkdir(outDir, { recursive: true })
  const outFile = resolve(outDir, 'index.mjs')

  await build({
    entryPoints: [resolve('custom/server/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: outFile,
  })

  const child = spawn(process.execPath, [outFile, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: process.env,
  })

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? 0)
  })
}

void main().catch((err) => {
  console.error(err)
  process.exit(1)
})
