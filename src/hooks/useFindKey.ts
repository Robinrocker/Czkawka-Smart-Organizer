import { useEffect, type RefObject } from 'react'
import { modalOpen } from '../lib/utils'

/** Ctrl+F 聚焦所在页面的搜索框；各页保持挂载，只有看得见的那个响应。 */
export function useFindKey(input: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f') return
      if (!input.current?.offsetParent || modalOpen()) return
      e.preventDefault()
      input.current.focus()
      input.current.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [input])
}
