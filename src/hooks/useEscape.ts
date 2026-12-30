import { useEffect, useRef, type RefObject } from 'react'
import { modalOpen } from '../lib/utils'

/** 页面级 Esc：元素可见时才响应；浮层、菜单会先处理自己的 Esc，输入框和对话框里的不算。 */
export function useEscape(root: RefObject<HTMLElement | null>, onEscape: () => void) {
  const latest = useRef(onEscape)
  latest.current = onEscape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && root.current?.offsetParent && !modalOpen()
        && !(e.target as Element).closest?.('input:not([type=range]), textarea, select, dialog')) latest.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [root])
}
