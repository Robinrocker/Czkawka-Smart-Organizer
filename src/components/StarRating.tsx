import { Star } from 'lucide-react'
import { useState } from 'react'
import { cx } from '../lib/utils'

const STARS = [1, 2, 3, 4, 5]
const SIZES = { sm: { icon: 13, box: 'h-5 w-[18px]' }, md: { icon: 18, box: 'h-7 w-6' } }

interface StarRatingProps {
  /** 0 为未评分 */
  value: number
  /** 评分对象，用于读屏 */
  label: string
  size?: keyof typeof SIZES
  /** 保存评分，失败时由调用方提示；完成前先显示新评分，失败则退回 */
  onChange(rating: number): Promise<unknown>
}

/** 五星打分：悬停预览，点当前星数清除评分。 */
export function StarRating({ value, label, size = 'md', onChange }: StarRatingProps) {
  const [hover, setHover] = useState(0)
  const [pending, setPending] = useState<number>()
  const { icon, box } = SIZES[size]
  const current = pending ?? value
  const shown = hover || current
  const rate = async (star: number) => {
    // 上一次还没存完时不接受新的点击，避免先后顺序错乱
    if (pending !== undefined) return
    const next = star === value ? 0 : star
    // 清除后要立即看到空星，不能被悬停预览盖住
    setHover(0)
    setPending(next)
    try {
      await onChange(next)
    } finally {
      setPending(undefined)
    }
  }
  return (
    <div role="group" aria-label={`${label}，${current ? `当前 ${current} 星` : '未评分'}`} onPointerLeave={() => setHover(0)} className="inline-flex shrink-0 items-center">
      {STARS.map((star) => {
        const clears = star === value
        const on = star <= shown
        return (
          <button key={star} type="button" aria-pressed={star === current} aria-label={clears ? `清除评分（当前 ${star} 星）` : `评 ${star} 星`}
            title={clears ? '再次点击清除评分' : `${star} 星`} onPointerEnter={() => setHover(star)} onClick={() => void rate(star)}
            className={cx('flex items-center justify-center rounded transition active:scale-90', box,
              on ? 'text-amber-600 dark:text-amber-400' : 'text-faint/60', hover > 0 && on && star > current && 'opacity-60')}>
            <Star size={icon} strokeWidth={1.8} fill={on ? 'currentColor' : 'none'} aria-hidden />
          </button>
        )
      })}
    </div>
  )
}

/** 小金星徽章，如「★ 5」；未评分时不显示。overlay 用于压在画面上。 */
export function RatingBadge({ rating, overlay, className }: { rating?: number; overlay?: boolean; className?: string }) {
  if (!rating) return null
  return (
    <span aria-label={`${rating} 星`} className={cx('inline-flex shrink-0 items-center gap-0.5 rounded-md font-semibold tabular-nums',
      overlay ? 'h-5 bg-black/60 px-1.5 text-2xs text-amber-300' : 'h-4 bg-amber-500/15 px-1 text-2xs text-amber-700 dark:text-amber-300', className)}>
      <Star size={10} strokeWidth={0} fill="currentColor" aria-hidden />{rating}
    </span>
  )
}
