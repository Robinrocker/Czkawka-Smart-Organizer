import { Search } from 'lucide-react'
import type { ReactNode } from 'react'
import { cx, fmt } from '../lib/utils'

export type PanelTab = 'tags' | 'actors'

interface SidePanelProps {
  tab: PanelTab
  tagCount: number
  actorCount: number
  tagsActive: boolean
  actorsActive: boolean
  onTab(tab: PanelTab): void
  children: ReactNode
}

export function SidePanel({ tab, tagCount, actorCount, tagsActive, actorsActive, onTab, children }: SidePanelProps) {
  const tabs: Array<{ id: PanelTab; label: string; count: number; active: boolean }> = [
    { id: 'tags', label: '标签', count: tagCount, active: tagsActive },
    { id: 'actors', label: '人物', count: actorCount, active: actorsActive },
  ]
  return (
    <aside aria-label="标签与人物筛选" className="flex w-[216px] shrink-0 flex-col border-r border-line">
      <div role="tablist" className="flex shrink-0 border-b border-line px-2">
        {tabs.map(({ id, label, count, active }) => (
          <button key={id} type="button" role="tab" id={`panel-tab-${id}`} aria-selected={tab === id} aria-controls="panel-body" onClick={() => onTab(id)}
            className={cx('-mb-px flex h-9 flex-1 items-center justify-center gap-1.5 border-b-2 text-sm transition-colors',
              tab === id ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg')}>
            {label}<span className="text-2xs font-normal tabular-nums text-faint">{fmt(count)}</span>
            {active && <span aria-label="有生效的筛选" className="h-1.5 w-1.5 rounded-full bg-accent" />}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="panel-body" aria-labelledby={`panel-tab-${tab}`} className="flex min-h-0 flex-1 flex-col">{children}</div>
    </aside>
  )
}

export function PanelSearch({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  return (
    <div className="relative my-2">
      <Search size={13} className="pointer-events-none absolute left-2.5 top-[9px] text-faint" aria-hidden />
      <input value={value} aria-label={label} placeholder={label} spellCheck={false}
        onChange={(e) => onChange(e.target.value)} className="field h-[30px] pl-7 text-xs" />
    </div>
  )
}
