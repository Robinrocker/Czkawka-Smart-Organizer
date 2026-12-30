import { Check, Folder, FolderPlus, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { joinPath, parseNewDir, pathKey, targetOptions, type TargetOption } from '../lib/intake'
import { cx, fmt } from '../lib/utils'
import type { IntakePlanItem, IntakeReassign, IntakeState } from '../types'
import { NewDirBadge } from './IntakeBadges'
import { Button, Modal } from './ui'

/** 一次最多列出的目录，更多时继续输入缩小范围 */
const LIMIT = 200

interface ReassignDialogProps {
  state: IntakeState
  plans: IntakePlanItem[]
  busy: boolean
  onClose(): void
  onSubmit(req: IntakeReassign): void
}

export function ReassignDialog({ state, plans, busy, onClose, onSubmit }: ReassignDialogProps) {
  const options = useMemo(() => targetOptions(state), [state])
  const [query, setQuery] = useState('')
  const [parent, setParent] = useState<TargetOption>()
  const [draft, setDraft] = useState('')
  const [reason, setReason] = useState('')

  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = options.filter((o) => words.every((w) => o.relPath.toLowerCase().includes(w)))
  const { rel, error } = parseNewDir(draft)
  // 填了新目录名就在所选目录下新建，否则直接用所选目录；名称与已有目录相同时不算新建
  const path = rel ? joinPath(parent?.path ?? state.targetRoot, rel) : parent?.path
  const existing = path && options.find((o) => pathKey(o.path) === pathKey(path))
  const label = existing ? existing.relPath : rel ? `${parent ? `${parent.relPath}/` : ''}${rel}` : ''
  const created = existing ? existing.created : !!rel
  const valid = !!path && !error && !busy

  const submit = () => {
    if (!valid) return
    onSubmit({ ids: plans.map((p) => p.id), targetDir: existing ? existing.path : path, createDir: created, reason: reason.trim() || undefined })
  }
  const enter = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    submit()
  }

  return (
    <Modal wide title={plans.length === 1 ? '改派目标' : `批量改派 ${fmt(plans.length)} 项`} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!valid} onClick={submit}>{created ? '新建并改派' : '改派到这里'}</Button>
      </>}>
      <p className="truncate text-xs text-muted" title={plans.map((p) => p.name).join('\n')}>
        {plans[0]?.name}{plans.length > 1 && ` 等 ${fmt(plans.length)} 项`}
      </p>
      <div className="relative mt-2.5">
        <Search size={14} className="pointer-events-none absolute left-2.5 top-[11px] text-faint" aria-hidden />
        <input value={query} aria-label="搜索目标目录" placeholder="搜索目标目录" spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            // 已选目录被搜索条件隐藏后不再保留，避免改派到看不见的地方
            if (parent && !e.target.value.toLowerCase().split(/\s+/).every((w) => parent.relPath.toLowerCase().includes(w))) setParent(undefined)
          }}
          onKeyDown={(e) => {
            // 只剩一个结果时，第一次回车选中它，第二次才提交
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !parent && !rel && hits.length === 1) {
              e.preventDefault()
              return setParent(hits[0])
            }
            enter(e)
          }}
          className="field h-9 pl-8" />
      </div>
      <div role="listbox" aria-label="目标目录" className="mt-2 h-56 overflow-y-auto rounded-xl border border-line p-1">
        {hits.slice(0, LIMIT).map((option) => {
          const active = option === parent
          return (
            <button key={option.path} type="button" role="option" aria-selected={active} onClick={() => setParent(active ? undefined : option)}
              className={cx('flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left -outline-offset-2', active ? 'bg-accent/[0.14] text-accent' : 'hover:bg-hover')}>
              <Folder size={14} className={cx('shrink-0', !active && 'text-faint')} aria-hidden />
              <span className="min-w-0 truncate" title={option.path}>{option.relPath}</span>
              {option.created && <NewDirBadge />}
              <span className="ml-auto shrink-0 text-xs tabular-nums text-muted">{option.created ? '' : `${fmt(option.count)} 项`}</span>
              {active && <Check size={14} className="shrink-0" aria-hidden />}
            </button>
          )
        })}
        {hits.length > LIMIT && <p className="px-2 py-1.5 text-xs text-muted">还有 {fmt(hits.length - LIMIT)} 个目录，继续输入可缩小范围。</p>}
        {!hits.length && <p className="px-2 py-6 text-center text-xs text-muted">没有匹配的目录。可以在下面输入名称新建。</p>}
      </div>
      <label className="mt-3 block">
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <FolderPlus size={13} aria-hidden />在「{parent?.relPath ?? '分类库根目录'}」下新建子目录（可选）
        </span>
        <input value={draft} placeholder="输入新目录名，可用 / 分级" spellCheck={false} aria-invalid={!!error}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={enter} className="field mt-1.5 h-9" />
      </label>
      <label className="mt-3 block">
        <span className="text-xs text-muted">改派理由（可选）</span>
        <input value={reason} spellCheck={false} onChange={(e) => setReason(e.target.value)} onKeyDown={enter} className="field mt-1.5 h-9" />
      </label>
      <p role="status" className={cx('mt-3 flex min-h-[19px] min-w-0 items-center gap-1.5 text-xs', error ? 'text-danger' : 'text-muted')}>
        {error || (label ? <>将移到 <b className="truncate font-medium text-fg">{label}</b>{created && <NewDirBadge />}</> : '选择一个目录，或输入名称新建。')}
      </p>
    </Modal>
  )
}
