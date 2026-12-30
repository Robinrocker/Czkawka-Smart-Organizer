import { ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronDown, Images, LayoutGrid, List, ListChecks, PanelRight, Search, SquareX, Tags, Video, X } from 'lucide-react'
import type { RefObject } from 'react'
import { nextSort, SORT_OPTIONS, type Facets, type GapPreset, type Sort } from '../lib/filters'
import { cx, fmt } from '../lib/utils'
import type { LibraryStats, SortBy } from '../types'
import { FilterButton } from './FilterButton'
import { Button, Segmented } from './ui'

export type ViewMode = 'grid' | 'list'

interface FilterBarProps {
  searchRef: RefObject<HTMLInputElement | null>
  query: string
  facets: Facets
  sort: Sort
  stats?: LibraryStats
  activeGap?: GapPreset['id']
  view: ViewMode
  tagsOpen: boolean
  /** 左侧面板里有生效的标签或人物筛选 */
  panelActive: boolean
  /** 点选文件时自动展开详情 */
  detailOpen: boolean
  /** 已加载、可被全选的数量 */
  loadedCount: number
  /** 符合筛选的总数 */
  total: number
  selectedCount: number
  onQuery(value: string): void
  onFacets(part: Partial<Facets>): void
  onGap(gap: GapPreset): void
  onSort(sort: Sort): void
  onView(value: ViewMode): void
  onToggleTags(): void
  onToggleDetail(): void
  onSelectAll(): void
  onClearSelection(): void
}

export function FilterBar(p: FilterBarProps) {
  const allSelected = p.loadedCount > 0 && p.selectedCount === p.loadedCount
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
      <div className="relative">
        <Button variant="ghost" icon={Tags} aria-label="标签与人物面板" title="显示或隐藏标签与人物面板" aria-pressed={p.tagsOpen}
          onClick={p.onToggleTags} className={cx(p.tagsOpen && 'bg-hover text-fg')} />
        {!p.tagsOpen && p.panelActive && <span className="pointer-events-none absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" />}
      </div>
      <div className="relative min-w-0 flex-1">
        <Search size={15} className="pointer-events-none absolute left-2.5 top-2 text-faint" aria-hidden />
        <input
          ref={p.searchRef}
          value={p.query}
          onChange={(e) => p.onQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && p.onQuery('')}
          aria-label="搜索媒体库"
          placeholder="搜索剧情、画面描述、人物、编号或文件名"
          spellCheck={false}
          className="field h-8 pl-8 pr-8"
        />
        {p.query && (
          <button type="button" aria-label="清空搜索" onClick={() => p.onQuery('')} className="absolute right-2 top-2 text-faint hover:text-fg">
            <X size={15} />
          </button>
        )}
      </div>
      {p.selectedCount > 0 && !allSelected && (
        <Button variant="ghost" icon={SquareX} aria-label="取消全选" title={`取消全选（已选 ${fmt(p.selectedCount)} 项）`} onClick={p.onClearSelection} />
      )}
      <Button icon={allSelected ? SquareX : ListChecks} disabled={!p.loadedCount}
        onClick={allSelected ? p.onClearSelection : p.onSelectAll}
        title={allSelected ? '取消全选（Esc）' : `选中已加载的 ${fmt(p.loadedCount)} 项（Ctrl+A）${p.total > p.loadedCount ? `，共 ${fmt(p.total)} 项，选中后可一键扩展到全部` : ''}`}>
        {allSelected ? '取消全选' : <span>全选<span className="max-[1180px]:hidden">当前 ({fmt(p.loadedCount)})</span></span>}
      </Button>
      <Segmented label="文件类型" value={p.facets.fileType} onChange={(fileType) => p.onFacets({ fileType })}
        options={[{ value: 'all', label: '全部' }, { value: 'image', label: '图片', icon: Images }, { value: 'video', label: '视频', icon: Video }]} />
      <FilterButton facets={p.facets} stats={p.stats} activeGap={p.activeGap} onChange={p.onFacets} onGap={p.onGap} />
      <div role="group" aria-label="排序" className="flex h-8 shrink-0 items-center rounded-lg bg-hover p-0.5">
        <div className="relative flex items-center">
          <select value={p.sort.by} onChange={(e) => p.onSort(nextSort(p.sort, e.target.value as SortBy))} aria-label="排序方式" title="排序方式"
            className="h-7 appearance-none rounded-md bg-transparent pl-2 pr-6 text-xs text-muted transition hover:text-fg">
            {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value} className="bg-raised text-fg">{o.label}</option>)}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-1.5 text-faint" aria-hidden />
        </div>
        <button type="button" aria-label={p.sort.dir === 'asc' ? '升序，点击改为降序' : '降序，点击改为升序'} title={p.sort.dir === 'asc' ? '升序' : '降序'}
          onClick={() => p.onSort(nextSort(p.sort, p.sort.by))} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-fg">
          {p.sort.dir === 'asc' ? <ArrowUpNarrowWide size={14} aria-hidden /> : <ArrowDownWideNarrow size={14} aria-hidden />}
        </button>
      </div>
      <Segmented label="视图" iconOnly value={p.view} onChange={p.onView}
        options={[{ value: 'grid', label: '网格缩略图', icon: LayoutGrid }, { value: 'list', label: '列表', icon: List }]} />
      <Button variant="ghost" icon={PanelRight} aria-label="自动展开详情" title={p.detailOpen ? '点选文件时自动展开详情（已开启）' : '点选文件时自动展开详情（已关闭）'} aria-pressed={p.detailOpen}
        onClick={p.onToggleDetail} className={cx(p.detailOpen && 'bg-hover text-fg')} />
    </div>
  )
}
