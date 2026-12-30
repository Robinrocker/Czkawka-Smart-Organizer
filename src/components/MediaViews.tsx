import { ArrowDown, ArrowUp, Check, ExternalLink, FolderOpen, Play } from 'lucide-react'
import { memo, type MouseEvent } from 'react'
import { sourceMeta } from '../lib/sources'
import type { Sort } from '../lib/filters'
import { calcShootingAge, cx, fmtDuration, fmtMoment, fmtResolution, fmtSize, fmtTime } from '../lib/utils'
import type { FaceMatch, FacePerson, MediaItem, SortBy } from '../types'
import { AttributeTags } from './AttributeBadges'
import { CompilationBadge } from './CompilationBadge'
import { RatingBadge } from './StarRating'
import { FaceThumb, Thumb } from './Thumb'

export interface ItemHandlers {
  onPick(key: string, mods: { toggle: boolean; range: boolean }): void
  onOpen(item: MediaItem): void
  onReveal(item: MediaItem): void
  onMenu(item: MediaItem, x: number, y: number): void
}

interface ItemProps extends ItemHandlers {
  item: MediaItem
  selected: boolean
  /** 详情栏正在显示的文件 */
  focused: boolean
}

interface CardProps extends ItemProps {
  /** 没有批量操作的场合，不显示勾选框 */
  single?: boolean
  /** 以脸搜图的命中信息：显示相似度、出现时间与命中的人脸 */
  match?: FaceMatch
  /** 人物详情里的作品：单独一行写明发行年份，知道出生年份时附上拍摄时年龄 */
  person?: Pick<FacePerson, 'birthYear'>
}

const itemEvents = ({ item, onPick, onOpen, onMenu }: ItemProps) => ({
  onClick: (e: MouseEvent) => {
    e.stopPropagation()
    onPick(item.contentKey, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey })
  },
  onDoubleClick: (e: MouseEvent) => {
    if (!e.ctrlKey && !e.shiftKey && !e.metaKey) onOpen(item)
  },
  onContextMenu: (e: MouseEvent) => {
    e.preventDefault()
    onMenu(item, e.clientX, e.clientY)
  },
})

/** 悬停快捷按钮：不影响选中，也不触发双击打开。 */
function QuickAction({ label, icon: Icon, onClick }: { label: string; icon: typeof Play; onClick(): void }) {
  return (
    <button type="button" tabIndex={-1} title={label} aria-label={label}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className="flex h-7 w-7 items-center justify-center rounded-lg bg-black/60 text-white hover:bg-black/80">
      <Icon size={14} aria-hidden />
    </button>
  )
}

const CheckBox = ({ item, selected, onPick, className }: ItemProps & { className: string }) => (
  <button type="button" tabIndex={-1} aria-label={selected ? '取消选中' : '加入选中'}
    onDoubleClick={(e) => e.stopPropagation()}
    onClick={(e) => {
      e.stopPropagation()
      onPick(item.contentKey, { toggle: true, range: e.shiftKey })
    }}
    className={cx('flex h-5 w-5 items-center justify-center rounded-full transition',
      selected ? 'bg-accent text-on-accent' : 'bg-black/45 text-white/80 opacity-0 ring-1 ring-inset ring-white/70 group-hover:opacity-100', className)}>
    <Check size={12} strokeWidth={3} aria-hidden />
  </button>
)

const similarityTone = (value: number) =>
  value >= 0.6 ? 'bg-ok text-on-accent' : value >= 0.5 ? 'bg-accent text-on-accent' : 'bg-black/65 text-white'

export const MediaCard = memo(function MediaCard(props: CardProps) {
  const { item, selected, focused, single, match, person, onOpen, onReveal } = props
  const age = person && calcShootingAge(item.releaseYear, person.birthYear)
  const meta = [item.code, !person && item.releaseYear, item.actor].filter(Boolean).join(' · ')
  return (
    <div role="option" aria-selected={selected} aria-label={item.name} data-key={item.contentKey} data-focused={focused || undefined} {...itemEvents(props)}
      className={cx('cv-card group rounded-xl p-1.5 transition-colors', selected ? 'bg-accent/[0.16]' : 'hover:bg-hover')}>
      <div className="relative">
        <Thumb item={item} className={cx('aspect-[4/3] rounded-lg', selected && 'ring-2 ring-accent')} />
        {!single && <CheckBox {...props} className="absolute left-1.5 top-1.5" />}
        {match && (
          <>
            <span title="人脸特征相似度，越高越可能是同一个人"
              className={cx('absolute left-1.5 top-1.5 flex h-6 items-center rounded-full px-2 text-xs font-semibold tabular-nums shadow-card', similarityTone(match.similarity))}>
              {Math.round(match.similarity * 100)}%
            </span>
            <FaceThumb path={match.thumbPath} className="!absolute bottom-1.5 right-1.5 h-11 w-11 rounded-full ring-2 ring-white/90" />
          </>
        )}
        {/* 悬停时让位给快捷按钮 */}
        {item.isCompilation && <CompilationBadge overlay className="absolute right-1.5 top-1.5 transition-opacity group-hover:opacity-0" />}
        <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <QuickAction label="打开" icon={ExternalLink} onClick={() => onOpen(item)} />
          <QuickAction label="在资源管理器中定位" icon={FolderOpen} onClick={() => onReveal(item)} />
        </div>
        <div className="absolute bottom-1.5 left-1.5 flex gap-1">
          {item.fileType === 'video' && (
            <span className="flex h-5 items-center gap-1 rounded-md bg-black/60 pl-1.5 pr-2 text-2xs font-medium text-white">
              <Play size={9} fill="currentColor" aria-hidden /><span className="tabular-nums">{match ? `出现于 ${fmtMoment(match.frameSec)}` : fmtDuration(item.duration) || '视频'}</span>
            </span>
          )}
          <RatingBadge rating={item.rating} overlay />
        </div>
      </div>
      <div className="px-1 pb-0.5 pt-1.5">
        <p title={item.name} className="truncate text-xs font-medium">{item.title || item.name}</p>
        {person && !!item.releaseYear && (
          <p title={age ? '按发行年份与出生年份推算，约数' : undefined} className="mt-0.5 truncate text-2xs font-medium tabular-nums text-accent">
            {item.releaseYear}年{age && ` · 拍时 ${age} 岁`}
          </p>
        )}
        <p className="mt-0.5 flex h-4 items-center gap-2 overflow-hidden whitespace-nowrap text-2xs text-faint">
          <span className="flex max-w-full shrink-0 items-center gap-1 empty:hidden">
            <AttributeTags item={item} />
            {meta && <span title={meta} className="min-w-0 truncate text-muted">{meta}</span>}
          </span>
          <TagPreview item={item} />
        </p>
      </div>
    </div>
  )
})

function TagPreview({ item, max = 4 }: { item: MediaItem; max?: number }) {
  if (!item.tags.length) return <span>未打标</span>
  return item.tags.slice(0, max).map((tag) => (
    <span key={tag} className="inline-flex shrink-0 items-center gap-1">
      <span className={cx('h-1 w-1 rounded-full', sourceMeta(item.tagSources[tag]?.[0] ?? '').dot)} />
      {tag}
    </span>
  ))
}

/** 列宽与窄屏时的隐藏规则见 index.css 的 .media-cols */
const COLUMNS = 'media-cols items-center gap-3 px-3'

export function ListHeader({ sort, onSort }: { sort: Sort; onSort(by: SortBy): void }) {
  const cell = (by: SortBy, label: string, right = false) => {
    const active = sort.by === by
    const Arrow = sort.dir === 'asc' ? ArrowUp : ArrowDown
    return (
      <button type="button" title={`按${label}排序`} onClick={() => onSort(by)}
        aria-label={`按${label}排序${active ? (sort.dir === 'asc' ? '，当前升序' : '，当前降序') : ''}`}
        className={cx('flex h-6 items-center gap-1 rounded hover:text-fg', right && 'justify-end', active && 'font-medium text-accent hover:text-accent')}>
        {label}{active && <Arrow size={11} strokeWidth={2.4} aria-hidden />}
      </button>
    )
  }
  return (
    <div className={cx(COLUMNS, 'sticky top-0 z-10 h-8 border-b border-line bg-canvas text-2xs text-faint')}>
      <span />{cell('name', '名称')}<span className="col-actor">人物</span>
      <div className="col-tags">{cell('tag_count', '标签')}</div>
      <span className="col-text">剧情与画面描述</span>
      {cell('size', '大小', true)}{cell('duration', '时长', true)}<span className="text-right">分辨率</span>
    </div>
  )
}

export const MediaRow = memo(function MediaRow(props: ItemProps) {
  const { item, selected, focused } = props
  return (
    <div role="option" aria-selected={selected} aria-label={item.name} data-key={item.contentKey} data-focused={focused || undefined} {...itemEvents(props)}
      className={cx('cv-row group h-[52px] border-b border-line transition-colors', COLUMNS, selected ? 'bg-accent/[0.16]' : 'hover:bg-hover')}>
      <div className="relative">
        <Thumb item={item} className="h-10 w-[52px] rounded-md" />
        <CheckBox {...props} className="absolute left-0.5 top-0.5 scale-90" />
        {item.fileType === 'video' && (
          <span className="absolute bottom-0.5 right-0.5 rounded bg-black/60 p-[3px] text-white"><Play size={8} fill="currentColor" aria-label="视频" /></span>
        )}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <p title={[item.fullPath, item.mtime && `修改于 ${fmtTime(item.mtime)}`].filter(Boolean).join('\n')} className="min-w-0 truncate text-sm">{item.name}</p>
          {item.isCompilation && <CompilationBadge />}
          <RatingBadge rating={item.rating} />
        </div>
        <p className="flex items-center gap-1 text-2xs text-faint">
          <AttributeTags item={item} />
          <span className="min-w-0 truncate">{[item.code, item.releaseYear, item.title || (!item.code && item.fullPath)].filter(Boolean).join(' · ')}</span>
        </p>
      </div>
      <span className="col-actor truncate text-xs text-muted">{item.actor || '–'}</span>
      <span className="col-tags flex gap-2 overflow-hidden whitespace-nowrap text-xs text-muted"><TagPreview item={item} max={6} /></span>
      <span className="col-text line-clamp-2 text-xs text-muted">{item.plotSummary || item.caption || '–'}</span>
      {[fmtSize(item.size), fmtDuration(item.duration), fmtResolution(item)].map((text, i) => (
        <span key={i} className="truncate text-right text-xs tabular-nums text-muted">{text || '–'}</span>
      ))}
    </div>
  )
})
