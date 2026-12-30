import { Check, PencilLine } from 'lucide-react'
import { memo } from 'react'
import { personLabel } from '../lib/faces'
import { cx, fmt } from '../lib/utils'
import type { FacePerson } from '../types'
import { RatingBadge } from './StarRating'
import { FaceThumb } from './Thumb'

/** 卡片上最多显示几个个人特点 */
const TAGS = 2

interface PersonCardProps {
  person: FacePerson
  selected: boolean
  /** 已有人物被选中：此时单击卡片是勾选，不是打开 */
  selecting: boolean
  /** 当前排序依据的数值，如「160cm」 */
  detail?: string
  onOpen(person: FacePerson): void
  onToggle(person: FacePerson): void
  onRename(person: FacePerson): void
}

export const PersonCard = memo(function PersonCard({ person, selected, selecting, detail, onOpen, onToggle, onRename }: PersonCardProps) {
  const label = personLabel(person)
  const tags = person.profileTags ?? []
  const reveal = 'opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100'
  return (
    <div className={cx('cv-person group relative rounded-2xl transition-colors', selected ? 'bg-accent/[0.16]' : 'hover:bg-hover')}>
      <button type="button" aria-pressed={selecting ? selected : undefined} title={selecting ? undefined : `查看 ${label}，按住 Ctrl 单击可多选`}
        onClick={(e) => (selecting || e.ctrlKey || e.metaKey ? onToggle(person) : onOpen(person))}
        className="flex w-full flex-col items-center rounded-2xl px-3 pb-3 pt-4 -outline-offset-2">
        <FaceThumb path={person.coverThumbPath} retry={person}
          className={cx('h-40 w-40 rounded-full shadow-card transition-shadow', selected && 'ring-4 ring-accent')} />
        <span className={cx('mt-3 max-w-full truncate text-base font-medium', !person.name && 'text-muted')}>{label}</span>
        <span className="mt-0.5 text-xs tabular-nums text-faint">{detail && <span className="font-medium text-muted">{detail} · </span>}{fmt(person.fileCount)} 个文件 · {fmt(person.faceCount)} 张人脸</span>
        {tags.length > 0 && (
          <span title={`个人特点：${tags.join('、')}`} className="mt-1.5 flex max-w-full items-center gap-1 text-2xs text-muted">
            {tags.slice(0, TAGS).map((tag) => <span key={tag} className="min-w-0 truncate rounded bg-hover px-1.5">{tag}</span>)}
            {tags.length > TAGS && <span className="shrink-0 tabular-nums text-faint">+{tags.length - TAGS}</span>}
          </span>
        )}
      </button>
      <RatingBadge rating={person.rating} overlay className="pointer-events-none absolute right-3 top-3" />
      <button type="button" aria-label={selected ? `取消选中 ${label}` : `选中 ${label}`} aria-pressed={selected} onClick={() => onToggle(person)}
        className={cx('absolute left-3 top-3 flex h-6 w-6 items-center justify-center rounded-full',
          selected ? 'bg-accent text-on-accent' : cx('bg-black/45 text-white/80 ring-1 ring-inset ring-white/70', !selecting && reveal))}>
        <Check size={14} strokeWidth={3} aria-hidden />
      </button>
      {!selecting && (
        <button type="button" aria-label={`给 ${label} ${person.name ? '改名' : '起名'}`} onClick={() => onRename(person)}
          className={cx('absolute left-1/2 top-[146px] inline-flex h-7 -translate-x-1/2 items-center gap-1 rounded-full bg-black/70 px-3 text-xs font-medium text-white hover:bg-black/85', reveal)}>
          <PencilLine size={12} aria-hidden />{person.name ? '改名' : '起名'}
        </button>
      )}
    </div>
  )
})
