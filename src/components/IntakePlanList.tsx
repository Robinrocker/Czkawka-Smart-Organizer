import { ArrowRight, ChevronRight, Eye, FolderInput, FolderOpen } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { canSelect, planKind, UNASSIGNED, type PlanGroup } from '../lib/intake'
import { cx, fmt, fmtSize } from '../lib/utils'
import type { IntakePlanItem } from '../types'
import { CheckBox, ConfidenceBadge, NewDirBadge, PlanChips } from './IntakeBadges'
import { PlanThumb } from './Thumb'
import { Button } from './ui'

/** 固定行高，只渲染可见部分：几千条计划也能顺滑滚动 */
const HEAD = 44
const ROW = 74
const OVERSCAN = 400

type Row = { top: number; height: number } & ({ group: PlanGroup; plan?: undefined } | { plan: IntakePlanItem; group?: undefined })

interface IntakePlanListProps {
  /** 滚动容器，键盘操作与关闭预览后焦点回到这里 */
  listRef: RefObject<HTMLDivElement | null>
  /** 传入时按目录分组显示，否则平铺 */
  groups?: PlanGroup[]
  plans: IntakePlanItem[]
  collapsed: ReadonlySet<string>
  picked: ReadonlySet<number>
  /** 高亮行：空格预览、回车打开的对象 */
  cursor?: number
  locked: boolean
  onCollapse(key: string): void
  onPick(ids: number[], add: boolean): void
  onCursor(id: number): void
  onLook(plan: IntakePlanItem): void
  onReveal(plan: IntakePlanItem): void
  onMenu(plan: IntakePlanItem, x: number, y: number): void
  onSelect(ids: Iterable<number>, selected: boolean): void
  onReassign(ids: number[]): void
}

export function IntakePlanList({ listRef: box, groups, plans, collapsed, picked, cursor, locked, onCollapse, onPick, onCursor, onSelect, ...actions }: IntakePlanListProps) {
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(800)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => entry.contentRect.height && setHeight(entry.contentRect.height))
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [box])

  const { rows, total } = useMemo(() => {
    const list: Row[] = []
    let at = 0
    const add = (row: { group: PlanGroup } | { plan: IntakePlanItem }, size: number) => {
      list.push({ ...row, top: at, height: size } as Row)
      at += size
    }
    for (const group of groups ?? [undefined]) {
      if (group) add({ group }, HEAD)
      if (!group || !collapsed.has(group.key)) for (const plan of group?.plans ?? plans) add({ plan }, ROW)
    }
    return { rows: list, total: at }
  }, [groups, plans, collapsed])

  // Shift 连选以屏幕上的顺序为准；回调保持稳定，未变化的行不重绘
  const anchor = useRef<number>(undefined)
  const latest = useRef({ rows, picked, onPick, onCursor })
  latest.current = { rows, picked, onPick, onCursor }
  const pick = useRef((id: number, range: boolean) => {
    const now = latest.current
    const order = now.rows.flatMap((r) => (r.plan ? [r.plan.id] : []))
    const from = range && anchor.current !== undefined ? order.indexOf(anchor.current) : -1
    const to = order.indexOf(id)
    if (from < 0) now.onPick([id], !now.picked.has(id))
    else now.onPick(order.slice(Math.min(from, to), Math.max(from, to) + 1), true)
    anchor.current = id
    now.onCursor(id)
  }).current

  // 高亮行移动时保持可见；刚打开或换筛选时仍从顶部看起
  const seen = useRef(cursor)
  useLayoutEffect(() => {
    if (seen.current === cursor) return
    seen.current = cursor
    const el = box.current!
    const row = latest.current.rows.find((r) => r.plan && r.plan.id === cursor)
    if (!row || !el.clientHeight) return
    if (row.top < el.scrollTop) el.scrollTop = row.top
    else if (row.top + row.height > el.scrollTop + el.clientHeight) el.scrollTop = row.top + row.height - el.clientHeight
  }, [box, cursor])

  const shown = rows.filter((r) => r.top + r.height > top - OVERSCAN && r.top < top + height + OVERSCAN)
  return (
    <div ref={box} data-scroll-root tabIndex={0} onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      className="plan-list h-full overflow-y-auto outline-none">
      <ul aria-label="入库计划" className="relative" style={{ height: total }}>
        {shown.map((row) => row.group ? (
          <GroupHead key={`g:${row.group.key}`} group={row.group} top={row.top} open={!collapsed.has(row.group.key)} locked={locked}
            onCollapse={onCollapse} onSelect={onSelect} onReassign={actions.onReassign} />
        ) : (
          <PlanRow key={row.plan.id} plan={row.plan} top={row.top} flat={!groups} picked={picked.has(row.plan.id)} current={row.plan.id === cursor}
            locked={locked} onPick={pick} onSelect={onSelect} {...actions} />
        ))}
      </ul>
    </div>
  )
}

function GroupHead({ group, top, open, locked, onCollapse, onSelect, onReassign }: {
  group: PlanGroup
  top: number
  open: boolean
  locked: boolean
  onCollapse(key: string): void
  onSelect(ids: number[], selected: boolean): void
  onReassign(ids: number[]): void
}) {
  const { key, created, plans } = group
  const usable = plans.filter(canSelect)
  const chosen = plans.filter((p) => p.selected).length
  const all = !!usable.length && chosen >= usable.length
  const ids = plans.map((p) => p.id)
  return (
    <li style={{ top, height: HEAD }} className="absolute inset-x-0 flex items-center border-b border-line bg-hover pr-3">
      <CheckBox checked={all ? true : chosen ? 'mixed' : false} label={`${all ? '取消勾选' : '勾选'}整组：${key}`} disabled={locked || !usable.length}
        title={usable.length ? (all ? '取消勾选整组' : '勾选整组') : '先给这些条目指定目标'} onChange={() => onSelect(ids, !all)} />
      <button type="button" aria-expanded={open} onClick={() => onCollapse(key)} className="flex h-full min-w-0 flex-1 items-center gap-2 text-left -outline-offset-2">
        <ChevronRight size={15} className={cx('shrink-0 text-faint transition-transform', open && 'rotate-90')} aria-hidden />
        <span className={cx('truncate font-medium', key === UNASSIGNED && 'text-src-plot')} title={key}>{key}</span>
        {created && <NewDirBadge />}
      </button>
      <span className="ml-3 shrink-0 text-xs tabular-nums text-muted">
        {usable.length ? `已勾选 ${fmt(chosen)} / ${fmt(plans.length)}` : `${fmt(plans.length)} 项`}
      </span>
      <Button variant="ghost" disabled={locked} onClick={() => onReassign(ids)} aria-label={`整组改派：${key}`} className="ml-1 !h-7 !px-2 text-xs">整组改派</Button>
    </li>
  )
}

const PlanRow = memo(function PlanRow({ plan, top, flat, picked, current, locked, onPick, onSelect, onLook, onReveal, onMenu, onReassign }: {
  plan: IntakePlanItem
  top: number
  flat: boolean
  picked: boolean
  current: boolean
  locked: boolean
  onPick(id: number, range: boolean): void
  onSelect(ids: number[], selected: boolean): void
  onLook(plan: IntakePlanItem): void
  onReveal(plan: IntakePlanItem): void
  onMenu(plan: IntakePlanItem, x: number, y: number): void
  onReassign(ids: number[]): void
}) {
  const usable = canSelect(plan)
  const previewable = planKind(plan) !== 'other'
  const action = '!h-7 !px-2 text-xs'
  return (
    <li aria-current={current || undefined} onClick={(e) => onPick(plan.id, e.shiftKey)} style={{ top, height: ROW }}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(plan, e.clientX, e.clientY)
      }}
      className={cx('absolute inset-x-0 flex items-center border-b border-line pr-3 transition-colors', picked ? 'bg-accent/[0.14]' : 'hover:bg-hover',
        current && 'ring-1 ring-inset ring-accent/60')}>
      {picked && <span className="absolute inset-y-0 left-0 w-[3px] bg-accent" aria-hidden />}
      <CheckBox checked={plan.selected} label={`移入 ${plan.name}`} disabled={locked || (!usable && !plan.selected)}
        title={usable ? undefined : '先用「改派目标」指定去向，才能勾选'} onChange={() => onSelect([plan.id], !plan.selected)} />
      <PlanThumb plan={plan} className="mr-3 h-[52px] w-[72px] shrink-0 rounded-md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center">
          {/* 点击冒泡到整行，键盘也能选中 */}
          <button type="button" aria-pressed={picked} title={plan.sourcePath} className="min-w-0 truncate text-left font-medium">{plan.name}</button>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden text-xs tabular-nums text-muted">
          <span className="shrink-0">{fmtSize(plan.size)}{plan.isDir && ` · ${fmt(plan.fileCount)} 个文件`}</span>
          <PlanChips plan={plan} />
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted">
          {flat && (
            <span className={cx('flex min-w-0 max-w-[55%] shrink-0 items-center gap-1', plan.targetRel ? 'text-fg' : 'text-src-plot')}>
              <ArrowRight size={12} className="shrink-0 text-faint" aria-hidden />
              <span className="truncate" title={plan.targetRel}>{plan.targetRel || '未指定目标'}</span>
              {plan.createDir && <NewDirBadge />}
            </span>
          )}
          <span className="min-w-0 truncate" title={plan.reason}>{plan.reason}</span>
        </div>
      </div>
      <div className="ml-3 flex shrink-0 items-center gap-1.5">
        <ConfidenceBadge value={plan.confidence} />
        {/* 按钮只作用于这一行，不改变选中；列表较窄时只显示图标 */}
        <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
          <Button variant="ghost" icon={Eye} disabled={!previewable} aria-label={`预览：${plan.name}`} title="快速预览 (Space)"
            onClick={() => onLook(plan)} className={action}><span className="plan-action">预览 (Space)</span></Button>
          <Button variant="ghost" icon={FolderOpen} aria-label={`定位：${plan.name}`} title={plan.isDir ? '在资源管理器中打开文件夹' : '在资源管理器中定位'}
            onClick={() => onReveal(plan)} className={action}><span className="plan-action">定位</span></Button>
          <Button variant="ghost" icon={FolderInput} disabled={locked} aria-label={`改派目标：${plan.name}`} title="改派目标"
            onClick={() => onReassign([plan.id])} className={action}><span className="plan-action">改派目标</span></Button>
        </div>
      </div>
    </li>
  )
})
