import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { applyTheme } from './hooks/useTheme'
import { loadPref } from './lib/utils'
import type { ThemeMode } from './types'

// 首帧前先用上次的主题，避免闪白
applyTheme(loadPref<ThemeMode>('theme', 'dark'))

const { default: App } = await import('./App')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
