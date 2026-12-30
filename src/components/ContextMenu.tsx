import type { LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

export interface MenuEntry {
  label: string
  icon: LucideIcon
  disabled?: boolean
  /** 在此项上方画分隔线 */
  divided?: boolean
  run(): void
}

export function ContextMenu({ x, y, entries, onClose }: { x: number; y: number; entries: MenuEntry[]; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = ref.current!
    setPos({ left: Math.min(x, window.innerWidth - w - 8), top: Math.min(y, window.innerHeight - h - 8) })
    ref.current!.querySelector('button')?.focus()
  }, [x, y])

  useEffect(() => {
    const outside = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose()
    document.addEventListener('pointerdown', outside)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') return onClose()
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    buttons[(at + step + buttons.length) % buttons.length]?.focus()
  }

  return (
    <div ref={ref} role="menu" style={pos} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}
      className="pop-in fixed z-50 min-w-[210px] rounded-xl bg-raised p-1 shadow-pop">
      {entries.map(({ label, icon: Icon, disabled, divided, run }) => (
        <div key={label} role="none" className={divided ? 'mt-1 border-t border-line pt-1' : undefined}>
          <button type="button" role="menuitem" disabled={disabled}
            onClick={() => {
              onClose()
              run()
            }}
            className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm outline-none hover:bg-hover focus:bg-hover disabled:opacity-40">
            <Icon size={15} strokeWidth={1.8} className="text-muted" aria-hidden />{label}
          </button>
        </div>
      ))}
    </div>
  )
}
