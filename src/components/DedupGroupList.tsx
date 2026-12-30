import { Check } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { keeper } from '../lib/dedup'
import { cx, fmt, fmtSize } from '../lib/utils'
import type { DedupGroup } from '../types'
import { RiskChips, StatusBadge } from './DedupBadges'
import { FileThumb } from './Thumb'

/** 固定行高，只渲染可见部分：上万组也能顺滑滚动 */
const ROW = 80
const OVERSCAN = 6

interface DedupGroupListProps {
  listRef: RefObject<HTMLDivElement | null>
  groups: DedupGroup[]
  activeId?: number
  locked: boolean
  onActive(id: number): void
  onToggle(id: number): void
}

export function DedupGroupList({ listRef, groups, activeId, locked, onActive, onToggle }: DedupGroupListProps) {
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(800)
  const at = groups.findIndex((g) => g.id === activeId)

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => entry.contentRect.height && setHeight(entry.contentRect.height))
    observer.observe(listRef.current!)
    return () => observer.disconnect()
  }, [listRef])

  // 键盘切组时让当前组保持可见
  useLayoutEffect(() => {
    const el = listRef.current!
    if (at < 0 || !el.clientHeight) return
    if (at * ROW < el.scrollTop) el.scrollTop = at * ROW
    else if ((at + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (at + 1) * ROW - el.clientHeight
  }, [at, listRef])

  const start = Math.max(0, Math.floor(top / ROW) - OVERSCAN)
  const shown = groups.slice(start, Math.ceil((top + height) / ROW) + OVERSCAN)
  // 当前组滚出渲染范围时元素不存在，不能再指向它
  const rendered = at >= start && at < start + shown.length
  return (
    <div ref={listRef} role="listbox" aria-label="重复组" tabIndex={0} data-scroll-root
      aria-activedescendant={rendered ? `dedup-${activeId}` : undefined}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)} className="h-full overflow-y-auto focus-visible:outline-none">
      <div className="relative" style={{ height: groups.length * ROW }}>
        {shown.map((group, i) => (
          <GroupRow key={group.id} group={group} index={start + i} count={groups.length} active={group.id === activeId}
            locked={locked} onActive={onActive} onToggle={onToggle} />
        ))}
      </div>
    </div>
  )
}

interface GroupRowProps {
  group: DedupGroup
  index: number
  count: number
  active: boolean
  locked: boolean
  onActive(id: number): void
  onToggle(id: number): void
}

const GroupRow = memo(function GroupRow({ group, index, count, active, locked, onActive, onToggle }: GroupRowProps) {
  const file = keeper(group) ?? group.files[0]
  return (
    <div id={`dedup-${group.id}`} role="option" aria-selected={active} aria-checked={group.selected} aria-posinset={index + 1} aria-setsize={count}
      onClick={() => onActive(group.id)} style={{ top: index * ROW, height: ROW }}
      className={cx('absolute inset-x-0 flex items-center gap-3 border-b border-line pl-1 pr-3 transition-colors',
        active ? 'bg-accent/[0.14]' : 'hover:bg-hover')}>
      {active && <span className="absolute inset-y-0 left-0 w-[3px] bg-accent" aria-hidden />}
      {/* 键盘用空格勾选，这里只服务鼠标，留出足够大的点击区域 */}
      <span onClick={(e) => {
        e.stopPropagation()
        onToggle(group.id)
      }} title={group.selected ? '取消勾选本组' : '勾选本组'} className={cx('flex h-full w-9 shrink-0 items-center justify-center', locked && 'opacity-45')}>
        <span className={cx('flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border transition-colors',
          group.selected ? 'border-accent bg-accent text-on-accent' : 'border-faint/60 bg-panel')}>
          {group.selected && <Check size={13} strokeWidth={3} aria-hidden />}
        </span>
      </span>
      {file && <FileThumb file={file} className="-ml-2 h-12 w-14 shrink-0 rounded-md" />}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-xs tabular-nums text-faint">#{group.id}</span>
          <span className="min-w-0 flex-1 truncate font-medium" title={file?.path}>{file?.name}</span>
          <StatusBadge status={group.aiStatus} />
        </div>
        <div className="mt-0.5 flex items-center gap-2 overflow-hidden text-xs tabular-nums text-muted">
          <span className="shrink-0">{fmt(group.files.length)} 份 · 每份 {fmtSize(group.size)}</span>
          <RiskChips group={group} />
        </div>
        {group.aiReason && <p className="mt-0.5 truncate text-2xs text-faint" title={group.aiReason}>{group.aiReason}</p>}
      </div>
    </div>
  )
})
