import { ChevronDown, History, ScanSearch, ShieldCheck, Sparkles } from 'lucide-react'
import type { AiTaskState } from '../hooks/useAiTask'
import type { Dedup } from '../hooks/useDedup'
import { FILE_TYPES, totals } from '../lib/dedup'
import { fmt, fmtSize } from '../lib/utils'
import type { AppConfig, DedupFileType } from '../types'
import { ScopeButton } from './ScopeButton'
import { TaskProgress } from './TaskProgress'
import { Button, Switch } from './ui'

interface DedupToolbarProps {
  config: AppConfig
  ai: AiTaskState
  dedup: Dedup
  fileType: DedupFileType
  visual: boolean
  onSaveConfig(config: AppConfig): Promise<boolean>
  onFileType(value: DedupFileType): void
  onVisual(value: boolean): void
  onScan(): void
  onAnalyze(): void
  onQuarantine(): void
  onHistory(): void
  onCancel(): void
}

export function DedupToolbar({ config, ai, dedup, ...p }: DedupToolbarProps) {
  const sum = totals(dedup.chosen)
  const batchCount = dedup.batches?.length ?? 0
  return (
    <header className="glass relative z-30 border-b border-line">
      <div className="flex min-h-[58px] flex-wrap items-center gap-2 px-4 py-2.5">
        <h1 className="sr-only">安全查重</h1>
        <ScopeButton config={config} onSave={p.onSaveConfig} requireRoots />
        <div className="relative shrink-0">
          <select value={p.fileType} aria-label="查重的文件类型" title="查重的文件类型" onChange={(e) => p.onFileType(e.target.value as DedupFileType)}
            className="h-8 appearance-none rounded-lg border border-line bg-panel/80 pl-3 pr-7 text-sm transition hover:bg-hover">
            {FILE_TYPES.map((type) => <option key={type} value={type} className="bg-raised text-fg">{type}</option>)}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-2 top-[9px] text-faint" aria-hidden />
        </div>
        <Button icon={ScanSearch} disabled={dedup.busy || !config.roots.length} onClick={p.onScan}
          title={config.roots.length ? '逐个比对文件内容，只读取，不移动任何文件' : '先选择要查重的文件夹'}>
          {dedup.scan ? '重新扫描' : '开始扫描'}
        </Button>
        <div className="flex shrink-0 items-center">
          <Button icon={Sparkles} disabled={dedup.busy || !dedup.groups.length} onClick={p.onAnalyze}
            title="用本地模型判断每组最适合保留哪一份；只给建议，人工指定的组不受影响">
            本地 AI 智能推荐留存
          </Button>
          <Switch label="含画面体检" checked={p.visual} onChange={p.onVisual} title="分析前先看目录里的画面内容，判断更准，但耗时更长" />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button icon={History} onClick={p.onHistory} aria-label={`历史批次与一键恢复，共 ${fmt(batchCount)} 个批次`}>
            历史批次与一键恢复
            {batchCount > 0 && <span className="-mr-1 min-w-[18px] rounded-full bg-hover px-1.5 text-center text-2xs tabular-nums text-muted">{fmt(batchCount)}</span>}
          </Button>
          <Button variant="primary" icon={ShieldCheck} disabled={dedup.busy || !sum.copies} onClick={p.onQuarantine}
            title={sum.copies ? `${fmt(sum.copies)} 份副本会移入隔离区，执行前会再次确认` : '先勾选要处理的组'}>
            执行安全隔离
            {sum.copies > 0 && <span className="font-normal tabular-nums">{fmt(sum.groups)} 组 · {fmtSize(sum.bytes)}</span>}
          </Button>
        </div>
      </div>
      <TaskProgress running={ai.running} onCancel={p.onCancel} />
    </header>
  )
}
