import { useEffect, useRef, type RefObject } from 'react'
import { keyboardOnControl } from '../lib/focus'
import { overlayOpen } from '../lib/utils'

interface RowKeys {
  /** ↑/↓，step 为 -1 或 1 */
  onMove(step: number): void
  /** 缺省时回车不响应 */
  onEnter?(): void
}

/**
 * 列表的方向键与回车：焦点在 root 内或没有焦点时响应，输入框、弹窗与菜单里不抢占。
 * 切换行之后焦点交还 list，接着按空格与回车才不会按到刚点过的按钮。
 */
export function useRowKeys(root: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, keys: RowKeys) {
  const latest = useRef(keys)
  latest.current = keys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
      const step = { ArrowUp: -1, ArrowDown: 1 }[e.key]
      if (!step && e.key !== 'Enter') return
      const target = e.target as HTMLElement
      if (!root.current?.offsetParent || overlayOpen() || (target !== document.body && !root.current.contains(target))) return
      if (target.closest('input:not([type=checkbox]), textarea, select')) return
      if (step) {
        list.current?.focus({ preventScroll: true })
        latest.current.onMove(step)
      } else {
        // 用 Tab 走到按钮上时回车仍是按下按钮
        if (!latest.current.onEnter || keyboardOnControl(target)) return
        if (!e.repeat) latest.current.onEnter()
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [root, list])
}
