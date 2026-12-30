import { cx } from '../lib/utils'

interface WebOptionProps {
  label: string
  /** 会发送哪些内容；label 已写明时可省略 */
  hint?: string
  checked: boolean
  /** 至少配好一个搜索 API Key */
  ready: boolean
  /** 可以勾选、但仍有 API 没配好时的说明，附设置入口 */
  note?: string
  /** 没有配置搜索 API 时的说明 */
  missing?: string
  onChange(checked: boolean): void
  onOpenSettings(): void
}

/** 联网开关：没有配置搜索 API 时不可勾选，并给出设置入口。 */
export function WebOption({ label, hint, checked, ready, note, missing = '尚未配置搜索 API，仅使用本地资料。', onChange, onOpenSettings }: WebOptionProps) {
  return (
    <>
      <label className={cx('flex items-start gap-2', !ready && 'text-muted')}>
        <input type="checkbox" checked={checked && ready} disabled={!ready} onChange={(e) => onChange(e.target.checked)} className="mt-[3px] accent-accent" />
        <span>{label}{hint && <span className="block text-xs text-muted">{hint}</span>}</span>
      </label>
      {(!ready || note) && (
        <p className="mt-1.5 pl-[21px] text-xs text-muted">
          {ready ? note : missing}
          <button type="button" onClick={onOpenSettings} className="text-accent hover:underline">去设置</button>
        </p>
      )}
    </>
  )
}
