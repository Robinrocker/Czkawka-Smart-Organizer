import { useState } from 'react'
import { personLabel } from '../lib/faces'
import type { FacePerson } from '../types'
import { FaceThumb } from './Thumb'
import { Button, Modal } from './ui'

interface RemovePersonDialogProps {
  person: FacePerson
  busy: boolean
  onClose(): void
  onConfirm(ignoreDir: boolean): void
}

export function RemovePersonDialog({ person, busy, onClose, onConfirm }: RemovePersonDialogProps) {
  const [ignoreDir, setIgnoreDir] = useState(!!person.name)
  return (
    <Modal title={`移除「${personLabel(person)}」？`} onClose={onClose}
      footer={<>
        <Button autoFocus onClick={onClose}>取消</Button>
        <Button variant="danger" className="bg-danger/10" disabled={busy} onClick={() => onConfirm(ignoreDir && !!person.name)}>确认移除</Button>
      </>}>
      <div className="flex items-start gap-4">
        <FaceThumb path={person.coverThumbPath} className="h-16 w-16 rounded-full" />
        <div className="min-w-0 flex-1">
          <p>仅从人脸库移除此人物记录并清理其写入的未锁定演员名，<b className="font-semibold">绝不删除硬盘上的任何视频或图片</b>。</p>
          <p className="mt-1.5 text-xs text-muted">名下的人脸样本会一并从人脸库删除，无法撤销。</p>
        </div>
      </div>
      {person.name && (
        <label className="mt-3 flex items-start gap-2 rounded-xl border border-line bg-hover px-3 py-2.5">
          <input type="checkbox" checked={ignoreDir} onChange={(e) => setIgnoreDir(e.target.checked)} className="mt-1 shrink-0 accent-accent" />
          <span className="min-w-0 break-words">同时将「{person.name}」加入非演员目录忽略名单（以后不再把同名题材文件夹建档为演员）</span>
        </label>
      )}
    </Modal>
  )
}
