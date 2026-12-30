import { X, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../lib/utils'

const VARIANTS = {
  primary: 'bg-accent text-on-accent font-medium hover:brightness-110',
  ok: 'bg-ok text-on-accent font-medium hover:brightness-110',
  soft: 'border border-line bg-panel/80 text-fg hover:bg-hover',
  ghost: 'text-muted hover:bg-hover hover:text-fg',
  danger: 'text-danger hover:bg-danger/10',
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANTS
  icon?: LucideIcon
  spin?: boolean
}

export function Button({ variant = 'soft', icon: Icon, spin, className, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-sm transition',
        'active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45',
        children ? 'px-3' : 'w-8',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {Icon && <Icon size={15} strokeWidth={1.9} className={cx('shrink-0', spin && 'animate-spin')} aria-hidden />}
      {children}
    </button>
  )
}

interface SegmentedProps<T extends string> {
  label: string
  value: T
  options: Array<{ value: T; label: string; icon?: LucideIcon }>
  onChange(value: T): void
  iconOnly?: boolean
}

export function Segmented<T extends string>({ label, value, options, onChange, iconOnly }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="flex h-8 shrink-0 items-center rounded-lg bg-hover p-0.5">
      {options.map(({ value: v, label: text, icon: Icon }) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          title={iconOnly ? text : undefined}
          aria-label={text}
          onClick={() => onChange(v)}
          className={cx(
            'flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md text-xs transition',
            iconOnly ? 'px-2' : 'px-2.5',
            v === value ? 'bg-raised font-medium text-fg shadow-card' : 'text-muted hover:text-fg',
          )}
        >
          {Icon && <Icon size={14} strokeWidth={1.9} aria-hidden />}
          {!iconOnly && text}
        </button>
      ))}
    </div>
  )
}

interface ThresholdFieldProps {
  label: string
  value: number
  fallback: number
  min: number
  max: number
  /** 滑块两端的含义 */
  low: string
  high: string
  onChange(value: number): void
}

export function ThresholdField({ label, value, fallback, min, max, low, high, onChange }: ThresholdFieldProps) {
  const id = useId()
  return (
    <div>
      <label className="flex items-baseline justify-between" htmlFor={id}>
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-accent">{value.toFixed(2)}</span>
      </label>
      <input id={id} type="range" min={min} max={max} step={0.01} value={value}
        onChange={(e) => onChange(Number(e.target.value))} className="mt-2 w-full" />
      <div className="flex justify-between text-2xs text-faint">
        <span>{low}</span>
        <button type="button" onClick={() => onChange(fallback)} className="hover:text-fg">恢复 {fallback}</button>
        <span>{high}</span>
      </div>
    </div>
  )
}

export function Switch({ label, checked, title, onChange }: { label: string; checked: boolean; title?: string; onChange(checked: boolean): void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} title={title} onClick={() => onChange(!checked)}
      className="inline-flex h-8 shrink-0 items-center gap-2 rounded-lg px-1 text-sm text-muted hover:text-fg">
      <span aria-hidden className={cx('flex h-[18px] w-8 items-center rounded-full p-0.5 transition-colors', checked ? 'bg-accent' : 'bg-faint/40')}>
        <span className={cx('h-3.5 w-3.5 rounded-full bg-white shadow-card transition-transform', checked && 'translate-x-3.5')} />
      </span>
      {label}
    </button>
  )
}

interface DialogProps {
  label: string
  onClose(): void
  className: string
  children: ReactNode
}

/** 原生 dialog：自带焦点圈定与 Esc 关闭；尺寸与位置由 className 决定。 */
export function Dialog({ label, onClose, className, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (!dialog.open) dialog.showModal()
    // React 的 autoFocus 早于 showModal，之后焦点会落到关闭按钮上；有输入框时交给输入框
    dialog.querySelector<HTMLInputElement>('input:not([type=checkbox])')?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className={cx('bg-panel p-0 text-fg shadow-pop', className)}
    >
      {children}
    </dialog>
  )
}

interface ModalProps {
  title: string
  onClose(): void
  children: ReactNode
  footer: ReactNode
  /** 内容较多时加宽 */
  wide?: boolean
}

export function Modal({ title, onClose, children, footer, wide }: ModalProps) {
  return (
    <Dialog label={title} onClose={onClose} className={cx('pop-in m-auto rounded-2xl', wide ? 'w-[560px]' : 'w-[440px]')}>
      <div className="flex items-center justify-between px-5 pb-1 pt-4">
        <h2 className="text-base font-semibold">{title}</h2>
        <Button variant="ghost" icon={X} aria-label="关闭" onClick={onClose} className="-mr-2" />
      </div>
      <div className="px-5 py-2">{children}</div>
      <div className="flex justify-end gap-2 px-5 pb-5 pt-3">{footer}</div>
    </Dialog>
  )
}

/** 设置页的分组卡片。 */
export const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="mt-7">
    <h2 className="mb-2 text-sm font-medium text-muted">{title}</h2>
    <div className="divide-y divide-line rounded-xl border border-line bg-panel/70 px-4">{children}</div>
  </section>
)

export function EmptyState({ icon: Icon, title, text, children }: {
  icon: LucideIcon
  title: string
  text: string
  children?: ReactNode
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <Icon size={30} strokeWidth={1.4} className="mb-1 text-faint" aria-hidden />
      <p className="text-base font-medium">{title}</p>
      <p className="max-w-sm text-sm text-muted">{text}</p>
      {children && <div className="mt-3 flex gap-2">{children}</div>}
    </div>
  )
}
