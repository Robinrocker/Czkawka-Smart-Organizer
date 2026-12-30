import { ArrowLeftRight, ShieldAlert, Usb } from 'lucide-react'
import { hasExternal } from '../lib/dedup'
import { cx } from '../lib/utils'
import type { DedupGroup } from '../types'

const STATUS: Record<string, string> = {
  AI推荐: 'bg-src-vlm/[0.14] text-src-vlm',
  待复核: 'bg-src-plot/[0.16] text-src-plot',
  人工: 'bg-src-manual/[0.14] text-src-manual',
}
const chip = 'inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 text-2xs'

export const StatusBadge = ({ status }: { status: string }) => (
  <span className={cx(chip, 'font-medium', STATUS[status] ?? 'bg-hover text-muted')}>{status}</span>
)

/** 跨盘、外接盘与程序目录标记；普通同盘组不显示。 */
export function RiskChips({ group }: { group: DedupGroup }) {
  const plain = cx(chip, 'border border-line text-muted')
  return (
    <>
      {group.crossDrive && <span className={plain}><ArrowLeftRight size={10} aria-hidden />跨盘</span>}
      {hasExternal(group) && <span className={plain}><Usb size={10} aria-hidden />外接盘</span>}
      {group.nearProgram && (
        <span className={cx(chip, 'bg-src-plot/[0.16] text-src-plot')} title="附近有可执行文件，可能是便携软件的资料，不参与批量勾选">
          <ShieldAlert size={10} aria-hidden />附近有程序
        </span>
      )}
    </>
  )
}
