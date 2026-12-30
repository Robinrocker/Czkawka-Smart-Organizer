import { CircleCheck, Copy, FolderOpen, History, RefreshCw, RotateCcw, TriangleAlert, X } from 'lucide-react'
import { useState } from 'react'
import type { Dedup } from '../hooks/useDedup'
import { useFileActions } from '../hooks/useFileActions'
import { cx, fmt, fmtSize } from '../lib/utils'
import type { QuarantineBatch, RestoreResult } from '../types'
import { Button, Dialog, EmptyState } from './ui'

/** 后端给的是时间文字；认不出格式时原样显示。 */
function fmtCreated(text: string) {
  const at = new Date(text)
  return Number.isNaN(at.getTime()) ? text || '时间未知' : at.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
}

export function RestoreDrawer({ dedup, onClose }: { dedup: Dedup; onClose(): void }) {
  const { batches, batchError, restoring, restored, locked } = dedup
  const [asking, setAsking] = useState('')
  const [loading, setLoading] = useState(false)
  const reload = async () => {
    setLoading(true)
    await dedup.reloadBatches()
    setLoading(false)
  }
  return (
    <Dialog label="历史隔离批次与一键恢复" onClose={onClose}
      className="slide-in my-0 ml-auto mr-0 h-screen max-h-none w-[480px] max-w-[92vw] overflow-hidden rounded-l-2xl">
      <div className="flex h-full flex-col">
        <header className="shrink-0 border-b border-line px-5 pb-3.5 pt-4">
          <div className="flex items-center gap-1">
            <h2 className="flex-1 text-base font-semibold">历史隔离批次</h2>
            <Button variant="ghost" icon={RefreshCw} spin={loading} aria-label="刷新批次" title="刷新" onClick={() => void reload()} />
            <Button variant="ghost" icon={X} aria-label="关闭" title="关闭（Esc）" onClick={onClose} className="-mr-2" />
          </div>
          <p className="mt-0.5 text-xs text-muted">只要没有清空隔离区，文件就还在原来的磁盘上。整批恢复会把它们移回原位，并收回当时留下的快捷方式。</p>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {batchError && (
            <p role="alert" className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">读取批次失败：{batchError}</p>
          )}
          {!batches ? !batchError && <div className="shimmer h-28 rounded-xl" />
            : !batches.length ? <EmptyState icon={History} title="还没有隔离记录" text="执行过安全隔离后，每一批都会出现在这里，随时可以撤销。" />
              : (
                <ul className="space-y-3">
                  {batches.map((batch) => (
                    <BatchCard key={batch.dirPath} batch={batch} result={restored[batch.dirPath]} running={restoring === batch.dirPath} locked={locked}
                      asking={asking === batch.dirPath} onAsk={(on) => setAsking(on ? batch.dirPath : '')}
                      onRestore={() => {
                        setAsking('')
                        void dedup.restore(batch)
                      }} />
                  ))}
                </ul>
              )}
        </div>
      </div>
    </Dialog>
  )
}

function BatchCard({ batch, result, running, locked, asking, onAsk, onRestore }: {
  batch: QuarantineBatch
  result?: RestoreResult
  running: boolean
  locked: boolean
  asking: boolean
  onAsk(on: boolean): void
  onRestore(): void
}) {
  const { copyPath, revealItem } = useFileActions()
  const left = Math.max(0, batch.movedCount - batch.restoredCount)
  const percent = batch.movedCount ? (batch.restoredCount / batch.movedCount) * 100 : 0
  return (
    <li className="rounded-xl border border-line px-4 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium tabular-nums">{fmtCreated(batch.createdAt)}</p>
          <p className="truncate text-2xs text-faint" title={batch.dirPath}>{batch.batchId}</p>
        </div>
        {left === 0 && batch.movedCount > 0 && (
          <span className="inline-flex items-center gap-1 text-xs text-ok"><CircleCheck size={13} aria-hidden />已全部恢复</span>
        )}
      </div>
      <dl className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
        {[['移入隔离区', `${fmt(batch.movedCount)} 份`], ['已恢复', `${fmt(batch.restoredCount)} 份`], ['总大小', fmtSize(batch.totalBytes)]].map(([label, value]) => (
          <div key={label}><dt className="text-2xs text-faint">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>
        ))}
      </dl>
      <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-hover" aria-hidden>
        <div className={cx('h-full rounded-full', running ? 'indeterminate w-1/3 bg-accent' : 'bg-ok transition-[width] duration-300')}
          style={running ? undefined : { width: `${percent}%` }} />
      </div>
      {result && !running && <RestoreReport result={result} />}
      {running ? (
        <p role="status" className="mt-3 text-xs text-muted">正在校验并移回原位，完成前请不要关闭软件…</p>
      ) : asking ? (
        <div role="alertdialog" aria-label="确认恢复这个批次" className="mt-3 rounded-lg bg-hover px-3 py-2.5">
          <p className="text-xs">把剩余的 <b className="font-semibold">{fmt(left)} 份文件</b>移回原来的位置？原位置如果已有其他文件，会跳过，不会覆盖。</p>
          <div className="mt-2.5 flex gap-2">
            <Button autoFocus onClick={() => onAsk(false)} className="flex-1">取消</Button>
            <Button variant="primary" icon={RotateCcw} disabled={locked} onClick={onRestore} className="flex-1">确认恢复</Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          {left > 0 && <Button icon={RotateCcw} disabled={locked} onClick={() => onAsk(true)} className="flex-1">一键撤销恢复</Button>}
          <Button variant="ghost" icon={FolderOpen} title="在资源管理器中打开流水记录所在的目录" onClick={() => revealItem({ fullPath: batch.dirPath })}>定位</Button>
          <Button variant="ghost" icon={Copy} title="流水记录保存在这个目录里" onClick={() => void copyPath({ fullPath: batch.dirPath })}>复制流水目录</Button>
        </div>
      )}
    </li>
  )
}

function RestoreReport({ result }: { result: RestoreResult }) {
  const clean = result.ok && !result.failed
  const Icon = clean ? CircleCheck : TriangleAlert
  return (
    <div role="status" className={cx('mt-3 flex gap-2 rounded-lg px-3 py-2 text-xs', clean ? 'bg-ok/[0.1]' : 'bg-danger/10')}>
      <Icon size={14} className={cx('mt-px shrink-0', clean ? 'text-ok' : 'text-danger')} aria-hidden />
      <div className="min-w-0">
        <p className="font-medium tabular-nums">成功 {fmt(result.restored)} · 跳过 {fmt(result.skipped)} · 失败 {fmt(result.failed)}</p>
        {(result.error || result.summary) && <p className="selectable mt-0.5 break-words text-muted">{result.error || result.summary}</p>}
      </div>
    </div>
  )
}
