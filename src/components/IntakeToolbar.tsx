import { ArrowRight, FolderInput, FolderOpen, RotateCcw, Sparkles } from 'lucide-react'
import type { AiTaskState } from '../hooks/useAiTask'
import { fmt } from '../lib/utils'
import type { IntakeMode } from '../types'
import { TaskProgress } from './TaskProgress'
import { Button, Segmented, Switch } from './ui'

const MODES: Array<{ value: IntakeMode; label: string }> = [{ value: 'files', label: '按文件' }, { value: 'folders', label: '按文件夹' }]

interface IntakeToolbarProps {
  ai: AiTaskState
  source: string
  target: string
  mode: IntakeMode
  faceLink: boolean
  hasSession: boolean
  selected: number
  busy: boolean
  onPick(which: 'source' | 'target'): void
  onMode(mode: IntakeMode): void
  onFaceLink(on: boolean): void
  onPlan(): void
  onExecute(): void
  onReset(): void
  onCancel(): void
}

export function IntakeToolbar(p: IntakeToolbarProps) {
  const ready = !!p.source && !!p.target
  return (
    <header className="glass relative z-30 shrink-0 border-b border-line">
      <h1 className="sr-only">智能入库</h1>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <div className="flex min-w-0 flex-[1_1_480px] items-center gap-1.5">
          <FolderField label="待入库源目录" path={p.source} disabled={p.busy} onClick={() => p.onPick('source')} />
          <ArrowRight size={15} className="shrink-0 text-faint" aria-hidden />
          <FolderField label="目标分类库" path={p.target} disabled={p.busy} onClick={() => p.onPick('target')} />
        </div>
        <Segmented label="分拣方式" value={p.mode} options={MODES} onChange={p.onMode} />
        <Switch label="联动人脸库" checked={p.faceLink} onChange={p.onFaceLink} title="用人脸库里已命名的人物辅助判断去向" />
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="ghost" icon={RotateCcw} disabled={p.busy || !p.hasSession} onClick={p.onReset} title="清空方案与对话记录，不影响任何文件">重置会话</Button>
          <Button variant="primary" icon={Sparkles} disabled={p.busy || !ready} onClick={p.onPlan}
            title={ready ? '只读取和分析，不移动任何文件' : '先选择源目录与目标分类库'}>
            {p.hasSession ? '重新生成方案' : '生成入库方案'}
          </Button>
          <Button variant="ok" icon={FolderInput} disabled={p.busy || !p.selected} onClick={p.onExecute}
            title={p.selected ? '执行前会再次确认' : '先勾选要移入的条目'}>
            执行安全移入 <span className="font-normal tabular-nums">(已选 {fmt(p.selected)} 项)</span>
          </Button>
        </div>
      </div>
      <TaskProgress running={p.ai.running} onCancel={p.onCancel} />
    </header>
  )
}

function FolderField({ label, path, disabled, onClick }: { label: string; path: string; disabled: boolean; onClick(): void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} title={path || `选择${label}`} aria-label={`${label}：${path || '未选择'}`}
      className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-line bg-panel/80 px-3 text-left transition hover:bg-hover disabled:opacity-60">
      <FolderOpen size={16} strokeWidth={1.8} className="shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-2xs text-faint">{label}</span>
        {/* 路径过长时省略开头，保留最能区分的末级目录 */}
        {path ? <span className="block truncate text-left [direction:rtl]"><bdi>{path}</bdi></span> : <span className="block truncate text-muted">点击选择文件夹</span>}
      </span>
    </button>
  )
}
