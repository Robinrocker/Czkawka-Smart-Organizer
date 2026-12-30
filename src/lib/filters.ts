import type {
  ActorStatusFilter, CaptionStatusFilter, CodeStatusFilter, CompilationStatusFilter, FileTypeFilter, LibraryStats, MosaicStatusFilter, PlotStatusFilter, SortBy, SortDir,
  SubtitleStatusFilter, TagStatusFilter,
} from '../types'

/** 除搜索词与排序之外的全部筛选条件。 */
export interface Facets {
  fileType: FileTypeFilter
  plotStatus: PlotStatusFilter
  tagStatus: TagStatusFilter
  codeStatus: CodeStatusFilter
  captionStatus: CaptionStatusFilter
  actorStatus: ActorStatusFilter
  compilationStatus: CompilationStatusFilter
  subtitleStatus: SubtitleStatusFilter
  mosaicStatus: MosaicStatusFilter
  actor: string | null
  /** 最低评分，0 为不限 */
  minRating: number
  include: string[]
  exclude: string[]
}

export const NO_FACETS: Facets = {
  fileType: 'all',
  plotStatus: 'all',
  tagStatus: 'all',
  codeStatus: 'all',
  captionStatus: 'all',
  actorStatus: 'all',
  compilationStatus: 'all',
  subtitleStatus: 'all',
  mosaicStatus: 'all',
  actor: null,
  minRating: 0,
  include: [],
  exclude: [],
}

export const sameFacets = (a: Facets, b: Facets) =>
  (Object.keys(NO_FACETS) as Array<keyof Facets>).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))

/** 「筛选」浮层管理的条件；激活数量也只统计这些。 */
export const STATUS_KEYS = ['plotStatus', 'tagStatus', 'codeStatus', 'captionStatus', 'actorStatus', 'compilationStatus', 'subtitleStatus', 'mosaicStatus'] as const

export const activeStatuses = (f: Facets) => STATUS_KEYS.filter((k) => f[k] !== 'all').length + Number(f.minRating > 0)

/** 最低评分的档位，媒体库与人物墙共用。 */
export const RATING_OPTIONS = [
  { value: '0', label: '全部' }, { value: '3', label: '≥3★' }, { value: '4', label: '≥4★' }, { value: '5', label: '5★' },
]

export interface GapPreset {
  id: 'untagged' | 'missingPlot' | 'codeMissingPlot' | 'codeShortPlot'
  label: string
  facets: Facets
  /** 后端没有对应统计时省略，界面不显示数量 */
  count?(stats: LibraryStats): number
}

/** 条件与后端统计口径一致（缺剧情只算视频），点进去的结果数才对得上。 */
export const GAPS: Record<GapPreset['id'], GapPreset> = {
  codeMissingPlot: {
    id: 'codeMissingPlot',
    label: '有编号、没剧情（补剧情队列）',
    facets: { ...NO_FACETS, fileType: 'video', codeStatus: 'has_code', plotStatus: 'no_plot' },
    count: (s) => s.codeMissingPlotCount,
  },
  codeShortPlot: {
    id: 'codeShortPlot',
    label: '有编号、剧情过短',
    facets: { ...NO_FACETS, codeStatus: 'has_code', plotStatus: 'short_plot' },
  },
  untagged: {
    id: 'untagged',
    label: '完全未打标',
    facets: { ...NO_FACETS, tagStatus: 'untagged' },
    count: (s) => s.untaggedCount,
  },
  missingPlot: {
    id: 'missingPlot',
    label: '缺剧情',
    facets: { ...NO_FACETS, fileType: 'video', plotStatus: 'no_plot' },
    count: (s) => s.missingPlotCount,
  },
}

export const SORT_OPTIONS: Array<{ value: SortBy; label: string; dir: SortDir }> = [
  { value: 'path', label: '路径', dir: 'asc' },
  { value: 'name', label: '文件名', dir: 'asc' },
  { value: 'mtime', label: '修改时间', dir: 'desc' },
  { value: 'size', label: '大小', dir: 'desc' },
  { value: 'duration', label: '时长', dir: 'desc' },
  { value: 'tag_count', label: '标签数', dir: 'desc' },
  { value: 'rating', label: '评分', dir: 'desc' },
  { value: 'release_year', label: '发行年份', dir: 'desc' },
]

export interface Sort {
  by: SortBy
  dir: SortDir
}

/** 再次选择同一列时反转方向，换列则用该列的常用方向。 */
export const nextSort = (sort: Sort, by: SortBy): Sort =>
  sort.by === by
    ? { by, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
    : { by, dir: SORT_OPTIONS.find((o) => o.value === by)?.dir ?? 'asc' }
