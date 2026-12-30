import { FolderLock, Link2, RotateCcw, ShieldCheck } from 'lucide-react'
import { copiesOf, isReview, isWholeDisk, keeper, needsRelease, totals } from '../lib/dedup'
import { fmt, fmtSize } from '../lib/utils'
import type { DedupGroup } from '../types'
import { Button, Modal } from './ui'

const PROMISES = [
  { icon: FolderLock, title: '同盘移入隔离区', text: '副本只移到各自磁盘根目录的「_Czkawka_隔离」，不跨盘搬运。' },
  { icon: Link2, title: '原位留下 .lnk 快捷方式', text: '从原来的位置双击，会打开保留的那一份。' },
  { icon: RotateCcw, title: '绝不永久删除', text: '每一步都写入流水，可在「历史批次与一键恢复」中整批撤销。' },
]

/** 各盘保留与移走的份数，执行前核对方向是否正确。 */
function byDrive(groups: DedupGroup[]) {
  const rows = new Map<string, { bus: string; kept: number; moved: number }>()
  const row = (drive: string, bus: string) => {
    if (!rows.has(drive)) rows.set(drive, { bus, kept: 0, moved: 0 })
    return rows.get(drive)!
  }
  for (const g of groups) {
    const keep = keeper(g)
    if (keep) row(keep.drive, keep.bus).kept++
    for (const f of copiesOf(g)) row(f.drive, f.bus).moved++
  }
  return [...rows].sort(([a], [b]) => a.localeCompare(b))
}

export function QuarantineDialog({ groups, roots, onClose, onConfirm }: {
  groups: DedupGroup[]
  roots: string[]
  onClose(): void
  onConfirm(): void
}) {
  const sum = totals(groups)
  const count = (match: (g: DedupGroup) => boolean) => groups.filter(match).length
  const cross = count((g) => g.crossDrive)
  const external = count(needsRelease)
  const program = count((g) => g.nearProgram)
  const review = count(isReview)
  const ai = count((g) => g.aiStatus === 'AI推荐')
  const warnings = [
    cross && `${fmt(cross)} 个跨盘组：保留原件所在的盘断开后，快捷方式会打不开。`,
    external && `${fmt(external)} 组涉及外接或类型不明的磁盘：拔盘或换电脑后，链接可能失效。`,
    program && `${fmt(program)} 组附近有程序文件：请确认不是便携软件在使用的资料。`,
    review && `${fmt(review)} 组仍是「待复核」：将按当前显示的保留原件执行。`,
    ai && `${fmt(ai)} 组的保留原件由本地 AI 推荐：请确认已经核对过。`,
    isWholeDisk(roots) && '扫描范围包含整个磁盘：请再次确认没有软件、工程或同步目录。',
  ].filter((text) => typeof text === 'string')

  return (
    <Modal wide title="确认执行安全隔离" onClose={onClose}
      footer={<>
        <Button onClick={onClose}>再检查一下</Button>
        <Button variant="primary" icon={ShieldCheck} onClick={onConfirm}>确认隔离 {fmt(sum.copies)} 份副本</Button>
      </>}>
      <p>
        已选 <b className="font-semibold">{fmt(sum.groups)} 组</b>，将把 <b className="font-semibold">{fmt(sum.copies)} 份副本</b>（共 {fmtSize(sum.bytes)}）移入隔离区。
      </p>
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-hover">
        {PROMISES.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex gap-3 px-3.5 py-2.5">
            <Icon size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden />
            <div><p className="font-medium">{title}</p><p className="text-xs text-muted">{text}</p></div>
          </li>
        ))}
      </ul>
      <table className="mt-3 w-full text-xs tabular-nums">
        <thead><tr className="text-left text-faint">
          <th className="py-1 font-normal">磁盘</th><th className="py-1 text-right font-normal">保留原件</th><th className="py-1 text-right font-normal">移入隔离区</th>
        </tr></thead>
        <tbody>
          {byDrive(groups).map(([drive, { bus, kept, moved }]) => (
            <tr key={drive} className="border-t border-line">
              <td className="py-1">{drive} <span className="text-muted">{bus}</span></td>
              <td className="py-1 text-right">{fmt(kept)}</td>
              <td className="py-1 text-right">{fmt(moved)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {warnings.length > 0 && (
        <ul className="mt-3 list-disc space-y-0.5 pl-4 text-xs text-src-plot">
          {warnings.map((text) => <li key={text}>{text}</li>)}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">隔离区仍占用原磁盘空间，确认无误并自行清空隔离区后才会真正释放。执行期间请暂停同步软件，不要改动这些文件。</p>
    </Modal>
  )
}
