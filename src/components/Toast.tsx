import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import { createContext, use, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cx, modalOpen } from '../lib/utils'

type Tone = 'ok' | 'error' | 'info'
type Notify = (tone: Tone, text: string) => void

const ToastContext = createContext<Notify>(() => {})
export const useToast = () => use(ToastContext)

const STYLE = {
  ok: { Icon: CircleCheck, color: 'text-ok' },
  error: { Icon: CircleAlert, color: 'text-danger' },
  info: { Icon: Info, color: 'text-accent' },
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Array<{ id: number; tone: Tone; text: string }>>([])
  const nextId = useRef(0)
  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), [])
  const notify = useCallback<Notify>((tone, text) => {
    const id = nextId.current++
    setToasts((list) => [...list.slice(-3), { id, tone, text }])
    setTimeout(() => dismiss(id), tone === 'error' ? 9000 : 4000)
  }, [dismiss])

  // 模态框在浏览器顶层，z-index 盖不过它；有模态框时把提示也放进顶层
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!toasts.length || !modalOpen()) return
    if (box.current!.matches(':popover-open')) box.current!.hidePopover()
    box.current!.showPopover()
  }, [toasts])

  return (
    <ToastContext value={notify}>
      {children}
      <div ref={box} popover="manual" aria-live="polite"
        className="toasts pointer-events-none fixed inset-auto bottom-[72px] right-4 z-50 m-0 flex w-[340px] flex-col gap-2 overflow-visible border-0 bg-transparent p-0 text-fg">
        {toasts.map(({ id, tone, text }) => {
          const { Icon, color } = STYLE[tone]
          return (
            <div key={id} className="pop-in pointer-events-auto flex items-start gap-2.5 rounded-xl bg-raised py-2.5 pl-3 pr-2 shadow-pop">
              <Icon size={16} className={cx('mt-px shrink-0', color)} aria-hidden />
              <p className="selectable max-h-40 min-w-0 flex-1 overflow-y-auto break-words">{text}</p>
              <button type="button" aria-label="关闭提示" onClick={() => dismiss(id)} className="rounded p-0.5 text-faint hover:text-fg">
                <X size={14} />
              </button>
            </div>
          )
        })}
      </div>
    </ToastContext>
  )
}
