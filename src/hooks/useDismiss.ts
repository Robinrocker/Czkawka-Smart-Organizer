import { useEffect, type RefObject } from 'react'

/** 浮层打开期间，点击 box 外部或按 Esc 时关闭。 */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, setOpen: (open: boolean) => void) {
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 标记已处理，页面级的 Esc（取消选中）不再响应
      e.preventDefault()
      setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [open, box, setOpen])
}
