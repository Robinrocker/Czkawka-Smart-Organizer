import { Captions, Check, Hash, Minus, ScanFace } from 'lucide-react'
import { CONFIDENCE } from '../lib/intake'
import { cx } from '../lib/utils'
import type { IntakeConfidence, IntakePlanItem } from '../types'

const TONE: Record<IntakeConfidence, string> = {
  high: 'bg-ok/[0.14] text-ok',
  medium: 'bg-accent/[0.14] text-accent',
  low: 'bg-src-plot/[0.16] text-src-plot',
  review: 'bg-src-plot/[0.16] text-src-plot',
  manual: 'bg-src-vlm/[0.14] text-src-vlm',
}
const chip = 'inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-2xs'

export const ConfidenceBadge = ({ value }: { value: IntakeConfidence }) => (
  <span className={cx(chip, 'font-medium', TONE[value] ?? 'bg-hover text-muted')}>{CONFIDENCE[value] ?? value}</span>
)

export const NewDirBadge = () => (
  <span className={cx(chip, 'bg-ok/[0.14] font-medium text-ok')} title="目录还不存在，执行移入时才会新建">新建</span>
)

/** 番号、人脸命中与字幕状态；没有的不显示。 */
export function PlanChips({ plan }: { plan: IntakePlanItem }) {
  const plain = cx(chip, 'border border-line text-muted')
  return (
    <>
      {plan.code && <span className={plain}><Hash size={10} aria-hidden />{plan.code}</span>}
      {plan.faceActor && (
        <span className={cx(chip, 'bg-src-auto/[0.14] text-src-auto')} title="人脸库认出的人物"><ScanFace size={10} aria-hidden />{plan.faceActor}</span>
      )}
      {plan.subtitleStatus && <span className={plain} title="字幕检测结果"><Captions size={10} aria-hidden />{plan.subtitleStatus}</span>}
    </>
  )
}

export function CheckBox({ checked, label, disabled, title, onChange }: {
  checked: boolean | 'mixed'
  label: string
  disabled?: boolean
  title?: string
  onChange(): void
}) {
  const Icon = checked === 'mixed' ? Minus : Check
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} title={title} disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onChange()
      }}
      className="flex h-full w-10 shrink-0 items-center justify-center -outline-offset-4 disabled:opacity-40">
      <span className={cx('flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border transition-colors',
        checked ? 'border-accent bg-accent text-on-accent' : 'border-faint/60 bg-panel')}>
        {checked && <Icon size={13} strokeWidth={3} aria-hidden />}
      </span>
    </button>
  )
}
