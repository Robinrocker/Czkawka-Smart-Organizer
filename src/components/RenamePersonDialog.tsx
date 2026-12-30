import { useState } from 'react'
import { personLabel } from '../lib/faces'
import type { FacePerson } from '../types'
import { FaceThumb } from './Thumb'
import { Button, Modal } from './ui'

/** 库里已有同名人物时的提醒；没有则返回空串。 */
export const duplicateHint = (persons: FacePerson[], personId: number, name: string) =>
  name && persons.some((p) => p.personId !== personId && p.name === name)
    ? `已有另一个「${name}」。如果是同一个人，可回到人物墙多选后合并。`
    : ''

interface RenamePersonDialogProps {
  person: FacePerson
  persons: FacePerson[]
  onClose(): void
  onSubmit(name: string, sync: boolean): void
}

export function RenamePersonDialog({ person, persons, onClose, onSubmit }: RenamePersonDialogProps) {
  const [draft, setDraft] = useState(person.name)
  const [sync, setSync] = useState(true)
  const name = draft.trim()
  const changed = name !== person.name
  const hint = duplicateHint(persons, person.personId, name)
  const submit = () => changed && onSubmit(name, sync)
  return (
    <Modal title={person.name ? `给「${person.name}」改名` : '给这个人物起名'} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!changed} onClick={submit}>{name || !changed ? '保存' : '恢复未命名'}</Button>
      </>}>
      <div className="flex items-center gap-4">
        <FaceThumb path={person.coverThumbPath} className="h-20 w-20 rounded-full" />
        <div className="min-w-0 flex-1">
          <input autoFocus value={draft} aria-label="人物姓名" placeholder={personLabel({ ...person, name: '' })} spellCheck={false}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
            }}
            className="field h-9" />
          <label className="mt-2.5 flex items-center gap-2">
            <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} className="accent-accent" />
            同步到媒体库人物字段
          </label>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">同步只填写空白或仍是旧名字的人物字段，已有的其他人物不会被覆盖。</p>
      {hint && <p role="status" className="mt-1.5 text-xs text-src-plot">{hint}</p>}
    </Modal>
  )
}
