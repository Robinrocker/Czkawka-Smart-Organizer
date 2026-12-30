import { ChevronsDownUp, ChevronsUpDown, FolderTree, List, MessagesSquare, Search } from 'lucide-react'
import { useRef } from 'react'
import { useFindKey } from '../hooks/useFindKey'
import { canSelect, INTAKE_FILTERS, type IntakeFilter, type IntakeView } from '../lib/intake'
import { cx, fmt } from '../lib/utils'
import type { IntakePlanItem, IntakeState } from '../types'
import { Button, Segmented } from './ui'

interface IntakeFilterBarProps {
  state: IntakeState
  /** 当前筛选与搜索下的条目 */
  view: IntakePlanItem[]
  filter: IntakeFilter
  query: string
  layout: IntakeView
  allCollapsed: boolean
  chatOpen: boolean
  /** 军师有待确认的方案，而面板正收起 */
  chatAlert: boolean
  locked: boolean
  onFilter(filter: IntakeFilter): void
  onQuery(query: string): void
  onLayout(layout: IntakeView): void
  onCollapseAll(): void
  onSelect(ids: number[], selected: boolean): void
  onRules(): void
  onToggleChat(): void
}

export function IntakeFilterBar({ state, view, filter, query, layout, locked, ...p }: IntakeFilterBarProps) {
  const { plans, rules } = state
  const searchRef = useRef<HTMLInputElement>(null)
  useFindKey(searchRef)
  const small = '!h-7 !px-2.5 text-xs'
  const ids = (list: IntakePlanItem[]) => list.map((plan) => plan.id)
  return (
    <div className="shrink-0 space-y-2 border-b border-line px-4 py-2">
      <div className="flex items-center gap-2">
        <Segmented label="视图" value={layout} onChange={p.onLayout}
          options={[{ value: 'group', label: '按目标目录', icon: FolderTree }, { value: 'flat', label: '平铺列表', icon: List }]} />
        {layout === 'group' && (
          <Button variant="ghost" icon={p.allCollapsed ? ChevronsUpDown : ChevronsDownUp} onClick={p.onCollapseAll}
            aria-label={p.allCollapsed ? '展开全部分组' : '折叠全部分组'} title={p.allCollapsed ? '展开全部分组' : '折叠全部分组'} />
        )}
        <div className="relative min-w-[140px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-[9px] text-faint" aria-hidden />
          <input ref={searchRef} value={query} aria-label="搜索文件名或目标" placeholder="搜索文件名、目标、番号或人物" spellCheck={false}
            onChange={(e) => p.onQuery(e.target.value)} className="field h-8 pl-8" />
        </div>
        <Button onClick={p.onRules} title="查看军师记住的分拣规则">
          已存规则<span className="-mr-1 min-w-[18px] rounded-full bg-hover px-1.5 text-center text-2xs tabular-nums text-muted">{fmt(rules.length)}</span>
        </Button>
        <Button icon={MessagesSquare} aria-expanded={p.chatOpen} onClick={p.onToggleChat} title={p.chatOpen ? '收起军师面板' : '打开军师面板'} className="relative">
          AI 军师
          {p.chatAlert && <span aria-label="有待确认的方案" className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-src-plot" />}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div role="group" aria-label="筛选入库计划" className="flex flex-wrap items-center gap-1">
          {INTAKE_FILTERS.map(({ value, label, match }) => (
            <button key={value} type="button" aria-pressed={filter === value} onClick={() => p.onFilter(value)}
              className={cx('inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-xs transition-colors',
                filter === value ? 'border-transparent bg-accent/[0.14] font-medium text-accent' : 'border-line text-muted hover:bg-hover hover:text-fg')}>
              {label}<span className="tabular-nums opacity-80">{fmt(plans.filter(match).length)}</span>
            </button>
          ))}
        </div>
        <div role="group" aria-label="批量勾选" className="flex items-center gap-1.5">
          <Button className={small} disabled={locked} onClick={() => p.onSelect(ids(plans.filter((plan) => plan.confidence === 'high')), true)}>勾选高置信度</Button>
          <Button className={small} disabled={locked || !view.some(canSelect)} title="勾选当前筛选与搜索下的全部条目，没有去向的除外" onClick={() => p.onSelect(ids(view), true)}>全选当前筛选</Button>
          <Button variant="ghost" className={small} disabled={locked || !plans.some((plan) => plan.selected)} onClick={() => p.onSelect(ids(plans), false)}>取消全选</Button>
        </div>
      </div>
    </div>
  )
}
