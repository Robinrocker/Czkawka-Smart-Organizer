import { Copy, FolderSearch, Funnel, ShieldCheck, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CompareModal } from '../components/CompareModal'
import { DedupFilterBar } from '../components/DedupFilterBar'
import { DedupGroupDetail } from '../components/DedupGroupDetail'
import { DedupGroupList } from '../components/DedupGroupList'
import { DedupToolbar } from '../components/DedupToolbar'
import { QuarantineDialog } from '../components/QuarantineDialog'
import { RestoreDrawer } from '../components/RestoreDrawer'
import { Button, EmptyState } from '../components/ui'
import type { AiTaskState } from '../hooks/useAiTask'
import { useDedup } from '../hooks/useDedup'
import { useFileActions } from '../hooks/useFileActions'
import { usePref } from '../hooks/usePref'
import { useSpaceKey } from '../hooks/useSpaceKey'
import { FILE_TYPES, keeper, kindOf, totals } from '../lib/dedup'
import { fmt, fmtSize } from '../lib/utils'
import type { AppConfig, DedupFile } from '../types'

interface DedupPageProps {
  config: AppConfig
  ai: AiTaskState
  onSave(config: AppConfig): Promise<boolean>
  /** 隔离或恢复移动了文件，媒体库与人物页需要刷新 */
  onLibraryChange(): void
}

export function DedupPage({ config, ai, onSave, onLibraryChange }: DedupPageProps) {
  const { attempt } = useFileActions()
  const dedup = useDedup(ai, onLibraryChange)
  const { scan, view, active, locked } = dedup
  const [fileType, setFileType] = usePref('dedupFileType', FILE_TYPES[0])
  const [visual, setVisual] = usePref('dedupVisual', false)
  const [dialog, setDialog] = useState<'confirm' | 'history'>()
  const [target, setTarget] = useState<DedupFile>()
  const page = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const keep = active && keeper(active)
  const compare = () => {
    const other = keep && kindOf(keep.name) === 'image' && active.files.find((f) => f !== keep && kindOf(f.name) === 'image')
    if (other) setTarget(other)
  }

  // ---- 键盘：↑↓ 切组，空格勾选，数字改选保留项，C 打开对比
  useSpaceKey(page, active && (() => dedup.toggle(active.id)))
  const onKey = (e: KeyboardEvent) => {
    if (!page.current?.offsetParent || !active || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey
      || document.querySelector('dialog[open]')) return
    const el = e.target as Element
    if (el.closest?.('input:not([type=checkbox]), textarea, select, [aria-expanded=true]')) return
    const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -8, PageDown: 8 }[e.key]
    if (step) {
      // 焦点移回列表，之后的空格才不会按到 Tab 走到过的按钮
      listRef.current?.focus({ preventScroll: true })
      dedup.move(step)
    } else if (/^[1-9]$/.test(e.key)) dedup.keep(active.id, Number(e.key) - 1)
    else if (e.key.toLowerCase() === 'c') compare()
    else return
    e.preventDefault()
  }
  const latestKey = useRef(onKey)
  latestKey.current = onKey
  useEffect(() => {
    const handler = (e: KeyboardEvent) => latestKey.current(e)
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const start = () => void dedup.run(config.roots, fileType)
  const scanning = ai.running?.kind === 'dedup_scan'
  const rootsChanged = !!scan && JSON.stringify(scan.roots) !== JSON.stringify(config.roots)
  const typeChanged = !!scan && scan.fileType !== fileType
  const all = totals(dedup.groups)

  return (
    <div ref={page} className="flex h-full flex-col">
      <DedupToolbar config={config} ai={ai} dedup={dedup} fileType={fileType} visual={visual} onSaveConfig={onSave}
        onFileType={setFileType} onVisual={setVisual} onScan={start} onAnalyze={() => void dedup.analyze(visual)}
        onQuarantine={() => setDialog('confirm')} onHistory={() => {
          setDialog('history')
          void dedup.reloadBatches()
        }} onCancel={() => void attempt('取消任务', ai.cancel)} />

      {dedup.stale ? (
        <Notice onClose={dedup.dismissStale} action={<Button className="!h-7 text-xs" disabled={dedup.busy || !config.roots.length} onClick={start}>重新扫描</Button>}>{dedup.stale}</Notice>
      ) : (rootsChanged || typeChanged) && (
        <Notice action={<Button className="!h-7 text-xs" disabled={dedup.busy || !config.roots.length} onClick={start}>重新扫描</Button>}>
          {rootsChanged ? '目录范围' : '文件类型'}已更改，下面仍是上一次扫描的结果。
        </Notice>
      )}

      {!scan || !dedup.groups.length ? (
        <div className="min-h-0 flex-1">
          {scanning ? (
            <EmptyState icon={FolderSearch} title="正在比对文件内容" text="只读取，不移动任何文件。你可以先去别的页面，完成后结果会留在这里。" />
          ) : scan ? (
            <EmptyState icon={ShieldCheck} title="没有待处理的重复组" text="当前范围内的重复文件都已处理，或没有发现重复。更换目录或文件类型后可以再次扫描。" />
          ) : (
            <EmptyState icon={Copy} title="找出内容重复的文件"
              text={config.roots.length ? '按文件内容比对，先看清每组保留哪一份，再决定是否移入隔离区。扫描不会改动任何文件。' : '先在左上角「范围」里添加要查重的文件夹，再开始扫描。扫描不会改动任何文件。'}>
              {config.roots.length > 0 && <Button variant="primary" disabled={dedup.busy} onClick={start}>开始扫描 {fmt(config.roots.length)} 个目录</Button>}
            </EmptyState>
          )}
        </div>
      ) : (
        <>
          <DedupFilterBar dedup={dedup} />
          <div className="flex min-h-0 flex-1">
            <section aria-label="重复组列表" className="flex w-[40%] min-w-[340px] max-w-[500px] shrink-0 flex-col border-r border-line">
              <div className="min-h-0 flex-1">
                {view.length ? (
                  <DedupGroupList listRef={listRef} groups={view} activeId={active?.id} locked={locked} onActive={dedup.setActiveId} onToggle={dedup.toggle} />
                ) : (
                  <EmptyState icon={Funnel} title="这个筛选下没有组" text="换一个筛选条件，或回到全部组。">
                    <Button onClick={() => dedup.setFilter('all')}>查看全部组</Button>
                  </EmptyState>
                )}
              </div>
              <p className="shrink-0 truncate border-t border-line px-4 py-2 text-xs tabular-nums text-muted">
                共 {fmt(all.groups)} 组，{fmt(all.copies)} 份可隔离副本，{fmtSize(all.bytes)}
              </p>
            </section>
            <section aria-label="组内文件" className="flex min-w-0 flex-1 flex-col">
              <div className="min-h-0 flex-1">
                {active && (
                  <DedupGroupDetail key={active.id} group={active} locked={locked} onKeep={(index) => dedup.keep(active.id, index)}
                    onToggle={() => dedup.toggle(active.id)} onCompare={setTarget} />
                )}
              </div>
              <p className="flex shrink-0 gap-4 overflow-hidden whitespace-nowrap border-t border-line px-5 py-2 text-xs text-muted">
                {[['↑ ↓', '切换组'], ['空格', '勾选本组'], ['1 2 3', '设为保留'], ['C', '图片对比']].map(([key, text]) => (
                  <span key={key}><kbd className="mr-1.5 rounded border border-line px-1.5 py-px font-sans text-2xs text-fg">{key}</kbd>{text}</span>
                ))}
              </p>
            </section>
          </div>
        </>
      )}

      {dialog === 'confirm' && scan && (
        <QuarantineDialog groups={dedup.chosen} roots={scan.roots} onClose={() => setDialog(undefined)} onConfirm={() => {
          setDialog(undefined)
          void dedup.quarantine()
        }} />
      )}
      {dialog === 'history' && <RestoreDrawer dedup={dedup} onClose={() => setDialog(undefined)} />}
      {target && active && keep && (
        <CompareModal group={active} left={keep} right={target} locked={locked}
          onDecide={(index) => dedup.decide(active.id, index)} onClose={() => setTarget(undefined)} />
      )}
    </div>
  )
}

const Notice = ({ children, action, onClose }: { children: ReactNode; action: ReactNode; onClose?: () => void }) => (
  <div role="status" className="flex shrink-0 items-center gap-2.5 border-b border-line bg-src-plot/[0.1] px-4 py-1.5 text-xs">
    <TriangleAlert size={14} className="shrink-0 text-src-plot" aria-hidden />
    <p className="min-w-0 flex-1">{children}</p>
    {action}
    {onClose && <Button variant="ghost" icon={X} aria-label="关闭提示" onClick={onClose} className="!h-7 !w-7" />}
  </div>
)
