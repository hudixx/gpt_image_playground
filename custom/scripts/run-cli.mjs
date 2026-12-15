import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

/**
 * 使用仓库已有 esbuild 编译并运行运维用户管理 CLI（custom/server/cli.ts）。
 */
async function main() {
  const outDir = resolve('node_modules/.tmp/custom-server')
  await mkdir(outDir, { recursive: true })
  const outFile = resolve(outDir, 'cli.mjs')

  await build({
    entryPoints: [resolve('custom/server/cli.ts')],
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
