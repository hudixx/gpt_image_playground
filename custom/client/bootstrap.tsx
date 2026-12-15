import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { CustomAuthShell } from './CustomAuthShell'

/**
 * 自托管多用户模式的独立启动入口。
 * 由 src/main.tsx 在显式开启 VITE_CUSTOM_AUTH=true 时动态加载调用。
 */
export function startCustomApp() {
  const rootEl = document.getElementById('root')
  if (!rootEl) {
    throw new Error('找不到应用挂载容器 #root')
  }
  createRoot(rootEl).render(
    <StrictMode>
      <CustomAuthShell />
    </StrictMode>,
  )
}
