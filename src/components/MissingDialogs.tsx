import { useState } from 'react'
import { fmt } from '../lib/utils'
import type { MediaItem } from '../types'
import { Button, Modal } from './ui'

interface RemoveMissingDialogProps {
  item: MediaItem
  /** 刚刚打开或定位失败，已知文件不在 */
  known: boolean
  onClose(): void
  onConfirm(item: MediaItem): Promise<void>
}

export function RemoveMissingDialog({ item, known, onClose, onConfirm }: RemoveMissingDialogProps) {
  const [busy, setBusy] = useState(false)
  return (
    <Modal title={known ? '磁盘上找不到这个文件' : '从索引移除失效项？'} onClose={onClose}
      footer={<>
        <Button autoFocus onClick={onClose}>{known ? '保留记录' : '取消'}</Button>
        <Button variant="danger" className="bg-danger/10" disabled={busy}
          onClick={() => {
            setBusy(true)
            void onConfirm(item)
          }}>从索引移除失效项</Button>
      </>}>
      <p className="selectable break-all rounded-lg bg-hover px-2.5 py-1.5 text-xs text-muted">{item.fullPath}</p>
      <p className="mt-2.5">{known ? '它可能已被移动、改名或删除。' : ''}仅从数据库移除这条失效路径记录，<b className="font-semibold">绝不删除任何磁盘文件</b>；移除前会再核对一次，文件仍在则不会移除。</p>
      <p className="mt-1.5 text-xs text-muted">没有其它副本时，它的标签、评分、剧情与人脸样本会一并移除，无法撤销。所在磁盘没有连接时会拒绝移除，不会误删记录。</p>
    </Modal>
  )
}

export function PurgeMissingDialog({ roots, onClose, onConfirm }: { roots: string[]; onClose(): void; onConfirm(): Promise<void> }) {
  return (
    <Modal title="清理失效条目？" onClose={onClose}
      footer={<>
        <Button autoFocus onClick={onClose}>取消</Button>
        <Button variant="danger" className="bg-danger/10" onClick={() => void onConfirm()}>确认清理</Button>
      </>}>
      <p>仅从数据库移除磁盘上已不存在的失效路径记录，<b className="font-semibold">绝不删除任何磁盘文件</b>。</p>
      {roots.length ? (
        <>
          <p className="mt-2.5 text-xs text-muted">检查范围（{fmt(roots.length)} 个目录）</p>
          <ul className="mt-1 max-h-32 overflow-y-auto rounded-lg bg-hover px-2.5 py-1.5 font-mono text-xs">
            {roots.map((root) => <li key={root} className="break-all">{root}</li>)}
          </ul>
        </>
      ) : <p className="mt-2.5 text-xs text-muted">检查范围：<b className="font-medium text-fg">全库</b></p>}
      <p className="mt-2.5 rounded-lg bg-src-plot/[0.12] px-2.5 py-2 text-xs text-src-plot">未连接的移动硬盘或网络盘会自动跳过，上面的记录全部保留；想一并检查，请先接好磁盘。</p>
      <p className="mt-2 text-xs text-muted">没有其它副本的条目，标签、评分、剧情与人脸样本会一并移除，无法撤销。</p>
    </Modal>
  )
}
