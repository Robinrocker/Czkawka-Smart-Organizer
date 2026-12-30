import { useMemo, useState } from 'react'
import { manualTagsOf } from '../lib/sources'
import { cx, fmt, sameTag, splitTags } from '../lib/utils'
import type { MediaItem, TagStat } from '../types'
import { TagChip } from './TagChip'
import { Button, Modal } from './ui'

interface DialogProps {
  items: MediaItem[]
  onClose(): void
  onSubmit(tags: string[]): void
}

export function AddTagDialog({ items, known, onClose, onSubmit }: DialogProps & { known: TagStat[] }) {
  const [tags, setTags] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const merge = (text: string) => splitTags([...tags, text].join(','))
  const commit = (text: string) => {
    setTags(merge(text))
    setDraft('')
  }
  const needle = draft.trim().toLowerCase()
  const hints = useMemo(
    () => known.filter((k) => !tags.some((t) => sameTag(t, k.tag)) && k.tag.toLowerCase().includes(needle)).slice(0, 14),
    [known, tags, needle],
  )
  const final = merge(draft)
  return (
    <Modal title={`为 ${fmt(items.length)} 个文件添加标签`} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!final.length} onClick={() => onSubmit(final)}>添加{final.length > 0 && ` ${final.length} 个标签`}</Button>
      </>}>
      <input autoFocus value={draft} aria-label="新标签" placeholder="输入标签后回车，可用逗号分隔" spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          // 输入框已空时再按一次回车即提交
          if (draft.trim()) commit(draft)
          else if (tags.length) onSubmit(tags)
        }}
        className="field h-9" />
      {tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1">
          {tags.map((tag) => <TagChip key={tag} tag={tag} source="manual" onRemove={() => setTags(tags.filter((t) => t !== tag))} />)}
        </div>
      )}
      {hints.length > 0 && (
        <>
          <p className="mb-1.5 mt-4 text-xs text-faint">库内常用</p>
          <div className="flex flex-wrap gap-1">
            {hints.map(({ tag }) => (
              <button key={tag} type="button" onClick={() => commit(tag)} className="h-6 rounded-md bg-hover px-2 text-xs text-muted hover:text-fg">{tag}</button>
            ))}
          </div>
        </>
      )}
    </Modal>
  )
}

export function RemoveTagDialog({ items, onClose, onSubmit }: DialogProps) {
  const [picked, setPicked] = useState<string[]>([])
  const counts = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of items) for (const tag of manualTagsOf(item)) map.set(tag, (map.get(tag) ?? 0) + 1)
    return [...map].sort((a, b) => b[1] - a[1])
  }, [items])
  return (
    <Modal title={`从 ${fmt(items.length)} 个文件移除标签`} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant="danger" disabled={!picked.length} onClick={() => onSubmit(picked)} className="bg-danger/10">移除{picked.length > 0 && ` ${picked.length} 个标签`}</Button>
      </>}>
      <p className="text-xs text-muted">只能移除手动添加的标签；向量、视觉与剧情标签由对应任务更新。</p>
      {counts.length ? (
        <div className="mt-3 flex max-h-60 flex-wrap gap-1.5 overflow-y-auto">
          {counts.map(([tag, count]) => {
            const on = picked.includes(tag)
            return (
              <button key={tag} type="button" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((t) => t !== tag) : [...picked, tag])}
                className={cx('flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs', on ? 'bg-danger/[0.14] text-danger line-through' : 'bg-hover')}>
                {tag}<span className="text-2xs tabular-nums opacity-70">{fmt(count)}</span>
              </button>
            )
          })}
        </div>
      ) : <p className="py-6 text-center text-sm text-faint">选中的文件没有手动标签</p>}
    </Modal>
  )
}
