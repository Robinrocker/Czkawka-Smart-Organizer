import type { Dedup } from '../hooks/useDedup'
import { FILTERS } from '../lib/dedup'
import { cx, fmt } from '../lib/utils'
import { Button, Segmented } from './ui'

/** 快捷筛选与批量勾选；批量勾选针对全部组，不受当前筛选影响。 */
export function DedupFilterBar({ dedup }: { dedup: Dedup }) {
  const { groups, filter, locked, allowUsb } = dedup
  const options = FILTERS.map(({ value, label, match }) => ({ value, label: `${label} ${fmt(groups.filter(match).length)}` }))
  const small = '!h-7 !px-2.5 text-xs'
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-2">
      <Segmented label="筛选重复组" value={filter} options={options} onChange={dedup.setFilter} />
      <div role="group" aria-label="批量勾选" className="flex items-center gap-1.5">
        <Button className={small} disabled={locked} onClick={() => dedup.bulk('same')}>勾选同盘组</Button>
        <Button className={small} disabled={locked} onClick={() => dedup.bulk('cross')}>勾选跨盘组</Button>
        <Button className={small} disabled={locked} onClick={() => dedup.bulk('review')} title="按各组当前显示的保留原件勾选，执行前请逐组核对">勾选待复核</Button>
        <Button variant="ghost" className={small} disabled={locked || !dedup.chosen.length} onClick={dedup.clear}>取消全选</Button>
      </div>
      <label className={cx('flex items-center gap-2 text-xs', allowUsb ? 'text-fg' : 'text-muted')}
        title="默认关闭。涉及外接盘或类型不明磁盘的组，打开后才能勾选和执行">
        <input type="checkbox" checked={allowUsb} disabled={locked} onChange={(e) => dedup.setAllowUsb(e.target.checked)} className="accent-accent" />
        允许外接 USB 盘参与批选
      </label>
    </div>
  )
}
