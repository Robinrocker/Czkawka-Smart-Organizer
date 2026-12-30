import { fmt } from '../lib/utils'

interface SelectAllBannerProps {
  allMatched: boolean
  selectedCount: number
  total: number
  onSelectMatched(): void
  onClear(): void
}

/** 「全选当前」之后，提示可以扩展到尚未加载的全部筛选结果。 */
export function SelectAllBanner({ allMatched, selectedCount, total, onSelectMatched, onClear }: SelectAllBannerProps) {
  const link = 'font-medium text-accent hover:underline'
  return (
    <div role="status" className="pop-in flex h-9 shrink-0 items-center justify-center gap-2 border-b border-line bg-accent/[0.1] px-4 text-sm tabular-nums">
      {allMatched ? (
        <>
          <span>已选择全部 <b className="font-semibold">{fmt(total)}</b> 项筛选结果，含尚未加载的</span>
          <button type="button" className={link} onClick={onClear}>清除选择</button>
        </>
      ) : (
        <>
          <span>已选当前页 <b className="font-semibold">{fmt(selectedCount)}</b> 项</span>
          <span aria-hidden className="text-faint">—</span>
          <button type="button" className={link} onClick={onSelectMatched}>选择全部 {fmt(total)} 项筛选结果</button>
        </>
      )}
    </div>
  )
}
