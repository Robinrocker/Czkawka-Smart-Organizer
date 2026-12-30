import { X } from 'lucide-react'
import { sourceMeta } from '../lib/sources'
import { cx } from '../lib/utils'

interface TagChipProps {
  tag: string
  source: string
  onClick?(): void
  onRemove?(): void
}

export function TagChip({ tag, source, onClick, onRemove }: TagChipProps) {
  return (
    <span className={cx('inline-flex h-6 max-w-full items-center rounded-md text-xs', sourceMeta(source).chip)}>
      <button
        type="button"
        title={onClick ? `按「${tag}」筛选` : tag}
        onClick={onClick}
        className={cx('min-w-0 truncate pl-2 hover:brightness-110', onRemove ? 'pr-1' : 'pr-2')}
      >
        {tag}
      </button>
      {onRemove && (
        <button type="button" aria-label={`移除手动标签 ${tag}`} title="移除手动标签" onClick={onRemove}
          className="mr-1 rounded p-0.5 opacity-60 hover:bg-hover hover:opacity-100">
          <X size={11} strokeWidth={2.4} />
        </button>
      )}
    </span>
  )
}
