import { BookOpenText, ScanEye, TagIcon, TagsIcon, UserRoundPen, X } from 'lucide-react'
import { fmt } from '../lib/utils'
import { Button } from './ui'

interface SelectionBarProps {
  count: number
  /** 已扩展到全部筛选结果 */
  allMatched: boolean
  /** 选中范围内可能有视频 */
  hasVideos: boolean
  /** 正在读取全部筛选结果 */
  preparing: boolean
  taskRunning: boolean
  /** 生成剧情时，查不到或无番号的改用本地音画 */
  localFallback: boolean
  onAdd(): void
  onRemove(): void
  onAssignActor(): void
  onVlm(): void
  onEnrich(): void
  onClear(): void
}

export function SelectionBar(p: SelectionBarProps) {
  return (
    // 窄窗口里两侧面板都展开时，省掉文字按钮的图标，免得压住面板
    <div role="toolbar" aria-label="批量操作" className="max-[1180px]:[&_button:not([aria-label])_svg]:hidden pop-in absolute bottom-3 left-1/2 z-20 flex w-max -translate-x-1/2 items-center gap-0.5 rounded-xl bg-raised p-1 shadow-pop">
      <span className="px-2.5 text-xs tabular-nums text-muted">{p.allMatched ? '全部筛选结果' : '已选'} <b className="font-semibold text-fg">{fmt(p.count)}</b></span>
      <Button variant="ghost" icon={TagIcon} disabled={p.preparing} onClick={p.onAdd} className="!px-2 text-xs">加 Tag</Button>
      <Button variant="ghost" icon={TagsIcon} disabled={p.preparing} onClick={p.onRemove} className="!px-2 text-xs">移除 Tag</Button>
      <Button variant="ghost" icon={UserRoundPen} disabled={p.preparing} onClick={p.onAssignActor} className="!px-2 text-xs" title="把选中的文件标记到一位演员">标记演员</Button>
      <Button variant="ghost" icon={ScanEye} disabled={p.taskRunning} onClick={p.onVlm} className="!px-2 text-xs">精打标</Button>
      <Button variant="ghost" icon={BookOpenText} disabled={p.taskRunning || !p.hasVideos} onClick={p.onEnrich} className="!px-2 text-xs"
        title={p.localFallback ? '查番号生成剧情，查不到或无番号的改用本地音画生成' : '查番号生成剧情'}>生成剧情</Button>
      <Button variant="ghost" icon={X} aria-label="取消选中" title="取消选中（Esc）" onClick={p.onClear} />
    </div>
  )
}
