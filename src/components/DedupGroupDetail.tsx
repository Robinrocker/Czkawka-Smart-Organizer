import { Columns2, Copy, ExternalLink, FolderOpen, Star, Usb } from 'lucide-react'
import { useFileActions } from '../hooks/useFileActions'
import { copiesOf, isExternal, keeper, keepsOnExternal, kindOf, movable } from '../lib/dedup'
import { cx, fmt, fmtSize, fmtTime } from '../lib/utils'
import type { DedupFile, DedupGroup } from '../types'
import { RiskChips, StatusBadge } from './DedupBadges'
import { FileThumb } from './Thumb'
import { Button } from './ui'

interface DedupGroupDetailProps {
  group: DedupGroup
  locked: boolean
  onKeep(index: number): void
  onToggle(): void
  onCompare(target: DedupFile): void
}

export function DedupGroupDetail({ group, locked, onKeep, onToggle, onCompare }: DedupGroupDetailProps) {
  const keep = keeper(group)
  const copies = copiesOf(group)
  const comparable = keep && kindOf(keep.name) === 'image' ? group.files.filter((f) => f !== keep && kindOf(f.name) === 'image') : []
  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-line px-5 py-3.5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tabular-nums">第 {group.id} 组</h2>
              <StatusBadge status={group.aiStatus} />
              <RiskChips group={group} />
            </div>
            <p className="mt-1 text-xs tabular-nums text-muted">
              {fmt(group.files.length)} 份，每份 {fmtSize(group.size)}。
              {group.selected ? `已勾选，执行后会隔离 ${fmt(copies.length)} 份副本。` : '未勾选，执行隔离时不会处理这一组。'}
            </p>
          </div>
          {comparable.length > 0 && (
            <Button icon={Columns2} onClick={() => onCompare(comparable[0])} className="!border-accent/50 !bg-accent/[0.12] font-medium !text-accent">
              并排 / 闪切像素对比
            </Button>
          )}
          <Button disabled={locked} onClick={onToggle} className="w-[92px]">{group.selected ? '取消勾选' : '勾选本组'}</Button>
        </div>
        {(group.aiReason || group.aiCategory) && (
          <p className="selectable mt-2 text-xs text-muted">
            {group.aiCategory && <>建议分类：<span className="text-fg">{group.aiCategory}</span></>}
            {group.aiCategory && group.aiReason && '；'}
            {group.aiReason && <>推荐理由：<span className="text-fg">{group.aiReason}</span></>}
          </p>
        )}
        {keepsOnExternal(group) && (
          <p className="mt-2 text-xs text-src-plot">保留原件在外接盘上，拔盘后其他盘上的快捷方式会打不开，因此这一组不能隔离。请先把内置盘上的副本设为保留。</p>
        )}
      </div>
      <ul data-scroll-root className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
        {group.files.map((file, index) => (
          <FileCard key={file.path} group={group} file={file} index={index} locked={locked}
            onKeep={() => onKeep(index)} onCompare={comparable.length > 1 && comparable.includes(file) ? () => onCompare(file) : undefined} />
        ))}
      </ul>
    </div>
  )
}

function FileCard({ group, file, index, locked, onKeep, onCompare }: {
  group: DedupGroup
  file: DedupFile
  index: number
  locked: boolean
  onKeep(): void
  onCompare?: () => void
}) {
  const { openItem, revealItem, copyPath } = useFileActions()
  const ref = { fullPath: file.path }
  const isKeep = index === group.keepIndex
  const moves = movable(group, file)
  return (
    <li aria-label={`第 ${index + 1} 份：${file.name}`}
      className={cx('flex gap-4 rounded-xl border p-3 transition-colors', isKeep ? 'border-ok/60 bg-ok/[0.08]' : 'border-line bg-panel/70')}>
      <FileThumb file={file} className="h-[96px] w-[128px] shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <kbd title={`按 ${index + 1} 设为保留`} className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-line font-sans text-2xs text-muted">{index + 1}</kbd>
          {isKeep ? (
            <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-ok px-2 text-xs font-semibold text-panel">
              <Star size={11} fill="currentColor" aria-hidden />保留原件
            </span>
          ) : (
            <span className={cx('inline-flex h-5 shrink-0 items-center rounded-md px-2 text-xs',
              moves && group.selected ? 'bg-src-plot/[0.18] font-medium text-src-plot' : 'bg-hover text-muted')}>
              {moves ? '拟移入隔离区' : '扩展名不同，原样保留'}
            </span>
          )}
          <span className="selectable min-w-0 truncate font-medium" title={file.name}>{file.name}</span>
        </div>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums text-muted">
          <span className={cx('inline-flex items-center gap-1', isExternal(file.bus) && 'font-medium text-src-plot')}>
            {isExternal(file.bus) && <Usb size={12} aria-hidden />}{file.drive} {file.bus}
          </span>
          <span>{file.folderClass || '未分类目录'}</span>
          <span>修改于 {fmtTime(file.mtime) || '未知时间'}</span>
        </p>
        <p className="selectable mt-1 break-all font-mono text-xs text-muted">{file.path}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {!isKeep && <Button disabled={locked} onClick={onKeep} className="!h-7 text-xs">设为保留</Button>}
          {onCompare && <Button variant="ghost" icon={Columns2} onClick={onCompare} className="!h-7 !px-2 text-xs">与原件对比</Button>}
          {/* 后端只允许打开图片与视频，定位不限类型 */}
          {kindOf(file.name) !== 'other' && (
            <Button variant="ghost" icon={ExternalLink} onClick={() => openItem(ref)} className="!h-7 !px-2 text-xs">打开</Button>
          )}
          <Button variant="ghost" icon={FolderOpen} onClick={() => revealItem(ref)} className="!h-7 !px-2 text-xs">定位</Button>
          <Button variant="ghost" icon={Copy} onClick={() => void copyPath(ref)} className="!h-7 !px-2 text-xs">复制路径</Button>
        </div>
      </div>
    </li>
  )
}
