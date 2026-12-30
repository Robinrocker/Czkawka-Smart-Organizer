import { Square } from 'lucide-react'
import { TASK_LABEL, type RunningTask } from '../hooks/useAiTask'
import { cx } from '../lib/utils'
import { Button } from './ui'

const cancelText = ({ kind }: RunningTask) =>
  kind === 'face_search' || kind === 'face_extract' || kind === 'face_lookup' || kind === 'dedup_scan' || kind === 'dedup_ai' || kind === 'intake_plan' || kind === 'intake_chat' || kind === 'face_refresh_covers' ? '正在取消…'
    : kind === 'intake_exec' ? '正在停止，已移入的文件会留在新位置…'
    : kind === 'face_recluster' ? '正在取消，人物归类不会改动…'
    : kind === 'normalize_tags' ? '正在取消，标签不会改动…'
      : '正在取消，已完成的结果会保留…'

/** 顶栏下方的任务进度条；没有任务时不占位置。 */
export function TaskProgress({ running, onCancel }: { running: RunningTask | null; onCancel(): void }) {
  if (!running) return null
  const { kind, message, percent, cancelling } = running
  return (
    <div role="status" className="flex h-10 items-center gap-3 border-t border-line px-4">
      <span className="shrink-0 font-medium">{TASK_LABEL[kind]}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted">{cancelling ? cancelText(running) : message}</span>
      <div className="h-1.5 w-52 shrink-0 overflow-hidden rounded-full bg-hover">
        <div
          className={cx('h-full rounded-full bg-accent', percent === null ? 'indeterminate w-1/3' : 'transition-[width] duration-300')}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted">{percent !== null && `${Math.round(percent)}%`}</span>
      {/* 移动文件与写流水必须成对完成，后端不接受中途取消 */}
      {kind === 'dedup_quarantine'
        ? <span className="shrink-0 text-xs text-faint">写入流水期间不能中断</span>
        : <Button variant="danger" icon={Square} disabled={cancelling} onClick={onCancel} className="h-7">取消</Button>}
    </div>
  )
}
