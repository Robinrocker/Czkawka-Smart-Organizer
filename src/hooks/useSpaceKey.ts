import { useEffect, useRef, type RefObject } from 'react'
import { keyboardOnControl } from '../lib/focus'
import { overlayOpen } from '../lib/utils'

/** 页面级空格键：root 可见且 onSpace 存在时才响应；正在输入、有弹窗或菜单打开时不抢占。 */
export function useSpaceKey(root: RefObject<HTMLElement | null>, onSpace: (() => void) | undefined) {
  const latest = useRef(onSpace)
  latest.current = onSpace
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
      if (!latest.current || !root.current?.offsetParent || overlayOpen()) return
      const target = e.target as HTMLElement
      if (target.isContentEditable || target.closest?.('input:not([type=checkbox]), textarea, select')) return
      // 用 Tab 走到按钮或复选框上时空格仍是按下它；鼠标点过的只是残留焦点
      if (keyboardOnControl(target)) return
      e.preventDefault()
      if (!e.repeat) latest.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [root])
}
