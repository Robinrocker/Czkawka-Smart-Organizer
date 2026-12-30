import { cx } from '../lib/utils'

/** 紫色「合集」徽章，区分单人作品与多人剪辑合集。overlay 用于压在画面上。 */
export function CompilationBadge({ overlay, className }: { overlay?: boolean; className?: string }) {
  return (
    <span title="合集或多人剪辑作品" className={cx('inline-flex shrink-0 select-none items-center rounded-md text-2xs font-semibold',
      overlay ? 'h-5 bg-violet-600 px-1.5 text-white shadow-card' : 'h-4 bg-violet-500/15 px-1 text-violet-700 dark:text-violet-300', className)}>
      合集
    </span>
  )
}
