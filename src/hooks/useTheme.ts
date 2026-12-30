import { useEffect, useRef } from 'react'
import type { ThemeMode } from '../types'
import { savePref } from '../lib/utils'

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')

export const resolveTheme = (mode: ThemeMode): 'dark' | 'light' =>
  mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : mode

export function applyTheme(mode: ThemeMode) {
  document.documentElement.dataset.theme = resolveTheme(mode)
}

/** 应用主题并跟随系统变化；切换时整页淡入淡出。 */
export function useTheme(mode: ThemeMode | undefined) {
  const first = useRef(true)
  useEffect(() => {
    if (!mode) return
    savePref('theme', mode)
    const changed = document.documentElement.dataset.theme !== resolveTheme(mode)
    if (changed && !first.current && document.startViewTransition) document.startViewTransition(() => applyTheme(mode))
    else applyTheme(mode)
    first.current = false
    if (mode !== 'system') return
    const follow = () => applyTheme(mode)
    systemDark.addEventListener('change', follow)
    return () => systemDark.removeEventListener('change', follow)
  }, [mode])
}
