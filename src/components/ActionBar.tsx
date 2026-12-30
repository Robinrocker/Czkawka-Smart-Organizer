import { FolderPen, History, RefreshCw } from 'lucide-react'
import type { AiTaskState } from '../hooks/useAiTask'
import { GAPS, type GapPreset } from '../lib/filters'
import { cx, fmt } from '../lib/utils'
import type { AppConfig, LibraryStats } from '../types'
import { ScopeButton } from './ScopeButton'
import { TaskButton, type TaskContext } from './TaskButton'
import { TaskProgress } from './TaskProgress'
import { Button } from './ui'

interface ActionBarProps {
  config: AppConfig
  stats?: LibraryStats
  ai: AiTaskState
  task: TaskContext
  refreshing: boolean
  /** 当前生效的缺口筛选 */
  activeGap?: GapPreset['id']
  onSaveConfig(config: AppConfig): Promise<boolean>
  /** 上次反查的文件数，0 表示还没有结果 */
  identified: number
  onShowIdentified(): void
  onGap(gap: GapPreset): void
  onAssignFolder(): void
  /** 正在清理失效条目 */
  purging: boolean
  onPurge(): void
  onRefresh(): void
  onCancel(): void
}

export function ActionBar(props: ActionBarProps) {
  const { stats, ai, task, refreshing } = props
  const busy = !!ai.running
  const disabled = busy || !stats?.dbExists
  return (
    <header className="glass relative z-30 border-b border-line">
      <div className="flex h-[58px] items-center gap-3 px-4">
        <h1 className="sr-only">媒体与剧情库</h1>
        <ScopeButton config={props.config} onSave={props.onSaveConfig}
          purge={{ busy: props.purging, disabled, run: props.onPurge }} />
        <div role="group" aria-label="当前范围统计" className="flex min-w-0 items-center gap-1 overflow-hidden">
          <Figure label="当前范围" value={stats?.totalIndexed}
            title={stats && `图片 ${fmt(stats.totalImages)}，视频 ${fmt(stats.totalVideos)}，已打标 ${fmt(stats.totalTagged)}`} />
          <Figure label="未打标" value={stats?.untaggedCount} active={props.activeGap === 'untagged'} title="只看没有任何标签的文件"
            onClick={() => props.onGap(GAPS.untagged)} />
          <Figure label="缺剧情" value={stats?.missingPlotCount} active={props.activeGap === 'missingPlot'}
            title={stats && `只看没有剧情简介的视频，其中 ${fmt(stats.codeMissingPlotCount)} 部已有编号`} onClick={() => props.onGap(GAPS.missingPlot)} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-[1240px]:gap-1">
          <Button variant="ghost" icon={FolderPen} disabled={!stats?.dbExists} aria-label="按目录标演员"
            title="按目录标演员：把一个文件夹里已索引的文件全部标记到一位演员" onClick={props.onAssignFolder}>
            <span className="max-[1339px]:hidden">按目录标演员</span>
          </Button>
          <TaskButton kind="auto_tag" primary disabled={disabled} {...task} />
          <TaskButton kind="vlm_tag" disabled={disabled} {...task} />
          <TaskButton kind="enrich_plot" disabled={disabled} {...task} />
          <TaskButton kind="media_identify" disabled={disabled} {...task} />
          <TaskButton kind="subtitle_generate" disabled={disabled} {...task} />
          {props.identified > 0 && (
            <Button variant="ghost" icon={History} aria-label="查看上次反查结果" title={`查看上次反查结果（${fmt(props.identified)} 个文件）`}
              onClick={props.onShowIdentified} />
          )}
          <Button variant="ghost" icon={RefreshCw} spin={refreshing} aria-label="刷新" title="刷新" onClick={props.onRefresh} />
        </div>
      </div>
      <TaskProgress running={ai.running} onCancel={props.onCancel} />
    </header>
  )
}

function Figure({ label, value, title, active, onClick }: {
  label: string
  value?: number
  title?: string
  active?: boolean
  onClick?(): void
}) {
  const body = (
    <>
      <span className={cx('text-2xs', active ? 'text-accent' : 'text-faint')}>{label}</span>
      <span className="text-base font-semibold leading-5 tabular-nums">{value === undefined ? '–' : fmt(value)}</span>
    </>
  )
  const box = 'flex shrink-0 flex-col-reverse items-start rounded-lg px-2.5 py-0.5'
  if (!onClick) return <div title={title} className={box}>{body}</div>
  return (
    <button type="button" title={active ? '再次点击取消此筛选' : title} aria-pressed={active} disabled={!value && !active} onClick={onClick}
      className={cx(box, 'transition-colors enabled:hover:bg-hover', active && 'bg-accent/[0.14] text-accent')}>
      {body}
    </button>
  )
}
