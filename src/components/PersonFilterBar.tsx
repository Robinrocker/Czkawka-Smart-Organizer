import { ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronDown } from 'lucide-react'
import { CUP_OPTIONS, PERSON_SORTS, type CupFilter, type PersonSortBy } from '../lib/faces'
import { RATING_OPTIONS } from '../lib/filters'
import type { SortDir } from '../types'
import { Segmented } from './ui'

export interface PersonSort {
  by: PersonSortBy
  dir: SortDir
}

interface PersonFilterBarProps {
  sort: PersonSort
  minRating: number
  cup: CupFilter
  onSort(sort: PersonSort): void
  onMinRating(value: number): void
  onCup(value: CupFilter): void
}

/** 人物墙上方的排序与筛选条，全部在本地完成。 */
export function PersonFilterBar({ sort, minRating, cup, onSort, onMinRating, onCup }: PersonFilterBarProps) {
  const ascending = sort.dir === 'asc'
  const Direction = ascending ? ArrowUpNarrowWide : ArrowDownWideNarrow
  const label = 'shrink-0 text-xs text-muted'
  return (
    <div role="group" aria-label="人物排序与筛选" className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
      <span className={label}>排序</span>
      <div className="flex h-8 shrink-0 items-center rounded-lg bg-hover p-0.5">
        <div className="relative flex items-center">
          {/* 换一项时从大到小排，作品多、评分高的在前 */}
          <select value={sort.by} aria-label="人物排序方式" onChange={(e) => onSort({ by: e.target.value as PersonSortBy, dir: 'desc' })}
            className="h-7 appearance-none rounded-md bg-transparent pl-2 pr-6 text-xs transition">
            {PERSON_SORTS.map((o) => <option key={o.value} value={o.value} className="bg-raised text-fg">{o.label}</option>)}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-1.5 text-faint" aria-hidden />
        </div>
        <button type="button" aria-label={ascending ? '升序，点击改为降序' : '降序，点击改为升序'} title={ascending ? '升序' : '降序'}
          onClick={() => onSort({ ...sort, dir: ascending ? 'desc' : 'asc' })}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-fg"><Direction size={14} aria-hidden /></button>
      </div>
      <span className={`${label} ml-3`}>最低评分</span>
      <Segmented label="最低评分" value={String(minRating)} options={RATING_OPTIONS} onChange={(value) => onMinRating(Number(value))} />
      <span className={`${label} ml-3`}>Cup</span>
      <Segmented<CupFilter> label="Cup" value={cup} options={CUP_OPTIONS} onChange={onCup} />
    </div>
  )
}
