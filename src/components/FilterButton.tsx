import { ListFilter } from 'lucide-react'
import { useRef, useState } from 'react'
import { useDismiss } from '../hooks/useDismiss'
import { activeStatuses, GAPS, NO_FACETS, RATING_OPTIONS, STATUS_KEYS, type Facets, type GapPreset } from '../lib/filters'
import { cx, fmt } from '../lib/utils'
import type { LibraryStats } from '../types'
import { Button, Segmented } from './ui'

type StatusKey = (typeof STATUS_KEYS)[number]

const ROWS: { [K in StatusKey]: { label: string; options: Array<{ value: Facets[K]; label: string }> } } = {
  plotStatus: {
    label: '剧情',
    options: [{ value: 'all', label: '全部' }, { value: 'has_plot', label: '已有剧情' }, { value: 'short_plot', label: '过短(<60字)' }, { value: 'no_plot', label: '未生成' },
      { value: 'web_not_found', label: '暂无网络资料' }],
  },
  tagStatus: {
    label: '标签',
    options: [{ value: 'all', label: '全部' }, { value: 'untagged', label: '未打标' }, { value: 'auto_only', label: '仅自动' }, { value: 'has_manual', label: '含手动' }],
  },
  codeStatus: { label: '编号', options: [{ value: 'all', label: '全部' }, { value: 'has_code', label: '有编号' }, { value: 'no_code', label: '无编号' }] },
  captionStatus: { label: '画面描述', options: [{ value: 'all', label: '全部' }, { value: 'has_caption', label: '有' }, { value: 'no_caption', label: '无' }] },
  actorStatus: { label: '人物', options: [{ value: 'all', label: '全部' }, { value: 'has_actor', label: '有' }, { value: 'no_actor', label: '无' }] },
  compilationStatus: { label: '合集', options: [{ value: 'all', label: '全部' }, { value: 'only', label: '仅合集' }, { value: 'exclude', label: '排除合集' }] },
  subtitleStatus: { label: '字幕', options: [{ value: 'all', label: '全部' }, { value: 'has', label: '有字幕' }, { value: 'none', label: '无字幕' }] },
  mosaicStatus: {
    label: '有码 / 无码',
    options: [{ value: 'all', label: '全部' }, { value: 'censored', label: '有码' }, { value: 'uncensored', label: '无码' }, { value: 'unknown', label: '未知' }],
  },
}

interface FilterButtonProps {
  facets: Facets
  stats?: LibraryStats
  activeGap?: GapPreset['id']
  onChange(part: Partial<Facets>): void
  onGap(gap: GapPreset): void
}

export function FilterButton({ facets, stats, activeGap, onChange, onGap }: FilterButtonProps) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDismiss(open, box, setOpen)
  const active = activeStatuses(facets)

  const row = <K extends StatusKey>(key: K) => (
    <div key={key} className="flex h-9 items-center justify-between gap-3">
      <span className="shrink-0 text-xs text-muted">{ROWS[key].label}</span>
      <Segmented<Facets[K]> label={ROWS[key].label} value={facets[key]} options={ROWS[key].options}
        onChange={(value) => onChange({ [key]: value } as Partial<Facets>)} />
    </div>
  )

  return (
    <div ref={box} className="relative">
      <Button icon={ListFilter} aria-expanded={open} title="按剧情、标签、编号等缺口与合集、字幕、有码/无码、评分筛选" onClick={() => setOpen(!open)}
        className={cx(active > 0 && 'border-accent/50')}>
        筛选
        {active > 0 && (
          <span aria-label={`已启用 ${active} 项`}
            className="-mr-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-2xs font-medium tabular-nums text-on-accent">{active}</span>
        )}
      </Button>
      {open && (
        <div role="dialog" aria-label="筛选" className="pop-in absolute right-0 top-10 z-40 max-h-[calc(100vh-150px)] w-[432px] overflow-y-auto rounded-xl bg-raised p-3 shadow-pop">
          <div className="flex h-5 items-center justify-between px-1">
            <span className="text-xs font-medium text-muted">一键预设</span>
            {active > 0 && (
              <button type="button" className="text-xs text-accent hover:underline"
                onClick={() => onChange({ ...Object.fromEntries(STATUS_KEYS.map((k) => [k, NO_FACETS[k]])), minRating: 0 })}>清除</button>
            )}
          </div>
          <div className="mt-1.5 flex flex-col gap-1">
            {[GAPS.codeMissingPlot, GAPS.codeShortPlot, GAPS.untagged].map((gap) => {
              const on = gap.id === activeGap
              return (
                <button key={gap.id} type="button" aria-pressed={on} onClick={() => onGap(gap)}
                  className={cx('flex h-8 items-center justify-between rounded-lg px-2.5 text-left transition-colors',
                    on ? 'bg-accent/[0.16] font-medium text-accent' : 'bg-hover hover:text-accent')}>
                  {gap.label}
                  {stats && gap.count && <span className="text-xs tabular-nums opacity-75">{fmt(gap.count(stats))}</span>}
                </button>
              )
            })}
          </div>
          <div className="mt-3 border-t border-line px-1 pt-2">
            {STATUS_KEYS.map((key) => row(key))}
            <div className="flex h-9 items-center justify-between gap-3">
              <span className="shrink-0 text-xs text-muted">最低评分</span>
              <Segmented label="最低评分" value={String(facets.minRating)} options={RATING_OPTIONS} onChange={(value) => onChange({ minRating: Number(value) })} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
