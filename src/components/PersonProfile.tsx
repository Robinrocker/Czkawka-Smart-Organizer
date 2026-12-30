import { Globe, IdCard, Lock, Pencil, X } from 'lucide-react'
import { useState } from 'react'
import { cupLetter, mergeProfileTags, PROFILE_LIMITS, PROFILE_TAG_MAX, PROFILE_TAG_PRESETS, PROFILE_TAG_SEPARATOR, profileText } from '../lib/faces'
import { cx, sameTag } from '../lib/utils'
import type { FacePerson, PersonProfile, UpdatePersonProfileRequest } from '../types'
import { Button, Modal } from './ui'

export type ProfileChange = Omit<UpdatePersonProfileRequest, 'personId'>

interface PersonProfileCardProps {
  person: FacePerson
  /** 有任务在运行，暂时不能联网 */
  busy: boolean
  webReady: boolean
  onFetch(): void
  /** 返回是否保存成功 */
  onUpdate(change: ProfileChange): Promise<boolean>
}

/** 演员档案条：出生年份、身高、体重、三围与备注，可联网补全或手动编辑；下方是个人特点。 */
export function PersonProfileCard({ person, busy, webReady, onFetch, onUpdate }: PersonProfileCardProps) {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const { profileNote: note, profileLocked: locked, profileTags: tags = [] } = person
  const text = profileText(person)
  const unlock = async () => {
    setSaving(true)
    await onUpdate({ profileLocked: false })
    setSaving(false)
  }
  const fetchHint = locked ? '档案已人工锁定，先解锁才能联网补全'
    : webReady ? '用 Serper / Tavily 搜索公开资料，仅发送演员名；查到的新值会替换旧值' : '请先配置 Serper 或 Tavily Key'
  return (
    <>
      <div role="group" aria-label="演员档案" className="mt-2 flex min-h-10 items-center gap-3 rounded-xl border border-line bg-panel/70 py-1 pl-3 pr-1.5">
        <IdCard size={16} strokeWidth={1.8} className="shrink-0 text-faint" aria-hidden />
        <p className="selectable min-w-0 flex-1 truncate text-xs" title={[text, note].filter(Boolean).join('\n') || undefined}>
          {text && <span className="text-sm font-medium tabular-nums">{text}</span>}
          {note && <span className={text ? 'ml-2.5 text-muted' : 'text-muted'}>{note}</span>}
          {!text && !note && <span className="text-faint">还没有档案资料</span>}
        </p>
        {locked && (
          <button type="button" disabled={saving} onClick={() => void unlock()} title="点击解锁，之后联网补全可以更新这份档案"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-ok/[0.14] px-2 text-xs font-medium text-ok hover:bg-ok/[0.22] disabled:opacity-45">
            <Lock size={12} aria-hidden />已人工锁定
          </button>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {/* 禁用的按钮不响应悬停，原因写在外层 */}
          <span title={fetchHint}>
            <Button variant="ghost" icon={Globe} disabled={busy || locked || !webReady} onClick={onFetch} className="!h-7 !px-2 text-xs">联网补全档案</Button>
          </span>
          <Button variant="ghost" icon={Pencil} onClick={() => setEditing(true)} className="!h-7 !px-2 text-xs">编辑档案</Button>
        </div>
        {editing && <ProfileDialog person={person} onClose={() => setEditing(false)} onSave={onUpdate} />}
      </div>
      {tags.length > 0 && (
        <ul aria-label="个人特点" className="mt-1.5 flex flex-wrap gap-1">
          {tags.map((tag) => <li key={tag} title={tag} className="selectable max-w-[200px] truncate rounded-full bg-accent/[0.12] px-2.5 py-0.5 text-xs text-accent">{tag}</li>)}
        </ul>
      )}
    </>
  )
}

type NumberField = keyof typeof PROFILE_LIMITS

/** 首行三项，次行三围与 Cup 共四项 */
const NUMBERS: Array<{ field: NumberField; label: string; unit: string; wide?: boolean }> = [
  { field: 'birthYear', label: '出生年份', unit: '年', wide: true },
  { field: 'heightCm', label: '身高', unit: 'cm', wide: true },
  { field: 'weightKg', label: '体重', unit: 'kg', wide: true },
  { field: 'bustCm', label: '胸围 B', unit: 'cm' },
  { field: 'waistCm', label: '腰围 W', unit: 'cm' },
  { field: 'hipCm', label: '臀围 H', unit: 'cm' },
]
const CUPS = Array.from({ length: 16 }, (_, i) => String.fromCharCode(65 + i))
const NOTE_MAX = 100

function ProfileDialog({ person, onClose, onSave }: { person: FacePerson; onClose(): void; onSave: PersonProfileCardProps['onUpdate'] }) {
  const cup = cupLetter(person.cup)
  const [draft, setDraft] = useState(() => ({
    ...Object.fromEntries(NUMBERS.map(({ field }) => [field, String(person[field] ?? '')])) as Record<NumberField, string>,
    cup, profileNote: person.profileNote, tags: person.profileTags ?? [], tagText: '',
  }))
  const [saving, setSaving] = useState(false)
  const set = (part: Partial<typeof draft>) => setDraft((old) => ({ ...old, ...part }))

  // 只提交改动过的字段：原有资料即使超出范围，不碰它也能保存别的
  const change: Partial<PersonProfile> = {}
  const invalid = new Set<NumberField>()
  for (const { field } of NUMBERS) {
    const text = draft[field].trim()
    const value = text ? Number(text) : null
    if (value === (person[field] ?? null)) continue
    const [min, max] = PROFILE_LIMITS[field]
    if (value !== null && !(Number.isInteger(value) && value >= min && value <= max)) invalid.add(field)
    else change[field] = value
  }
  if (draft.cup !== cup) change.cup = draft.cup
  const note = draft.profileNote.trim()
  if (note !== person.profileNote.trim()) change.profileNote = note
  // 还没按回车的输入同样算数
  const tags = mergeProfileTags(draft.tags, draft.tagText)
  const tagsChanged = tags.join() !== (person.profileTags ?? []).join()
  const tooMany = tagsChanged && tags.length > PROFILE_TAG_MAX
  if (tagsChanged) change.profileTags = tags

  const changed = Object.keys(change).length > 0
  // 没有改动时也可以只锁定现有资料
  const canSave = !saving && !invalid.size && !tooMany && (changed || !person.profileLocked)
  const save = async () => {
    if (!canSave) return
    setSaving(true)
    if (await onSave({ ...change, profileLocked: true })) onClose()
    else setSaving(false)
  }
  const first = NUMBERS.find(({ field }) => invalid.has(field))
  return (
    <Modal title={`编辑「${person.name}」的档案`} onClose={onClose}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant="primary" icon={Lock} disabled={!canSave} onClick={() => void save()}>{saving ? '正在保存…' : changed || invalid.size ? '保存并锁定' : '锁定现有档案'}</Button>
      </>}>
      <div onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || (e.target as Element).tagName !== 'INPUT') return
        e.preventDefault()
        void save()
      }}>
        <div className="grid grid-cols-12 gap-x-3 gap-y-2.5">
          {NUMBERS.map(({ field, label, unit, wide }) => {
            const [min, max] = PROFILE_LIMITS[field]
            return (
              <label key={field} className={wide ? 'col-span-4' : 'col-span-3'}>
                <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
                <span className="relative block">
                  <input value={draft[field]} inputMode="numeric" maxLength={4} aria-invalid={invalid.has(field)} placeholder={`${min}–${max}`} readOnly={saving}
                    onChange={(e) => set({ [field]: e.target.value })} className={`field h-8 pr-8 tabular-nums ${invalid.has(field) ? '!border-danger' : ''}`} />
                  <span className="pointer-events-none absolute right-2.5 top-2 text-xs text-faint">{unit}</span>
                </span>
              </label>
            )
          })}
          <label className="col-span-3">
            <span className="mb-1 block text-xs font-medium text-muted">Cup</span>
            <select value={draft.cup} disabled={saving} onChange={(e) => set({ cup: e.target.value })} className="field h-8 !px-2">
              <option value="" className="bg-raised text-fg">未填写</option>
              {(CUPS.includes(cup) || !cup ? CUPS : [...CUPS, cup]).map((letter) => <option key={letter} className="bg-raised text-fg">{letter}</option>)}
            </select>
          </label>
        </div>
        <TagField tags={draft.tags} text={draft.tagText} count={tags.length} invalid={tooMany} readOnly={saving} onChange={(next, text) => set({ tags: next, tagText: text })} />
        <label className="mt-2.5 block">
          <span className="mb-1 block text-xs font-medium text-muted">简介备注</span>
          <textarea value={draft.profileNote} rows={3} maxLength={Math.max(NOTE_MAX, person.profileNote.length)} readOnly={saving} spellCheck={false} placeholder="如出道年份、所属事务所"
            onChange={(e) => set({ profileNote: e.target.value })} className="field block resize-none py-1.5" />
        </label>
        {first
          ? <p role="alert" className="mt-2 text-xs text-danger">{first.label}应为 {PROFILE_LIMITS[first.field].join('–')} 之间的整数，留空表示清除</p>
          : tooMany ? <p role="alert" className="mt-2 text-xs text-danger">个人特点最多 {PROFILE_TAG_MAX} 个，请先去掉 {tags.length - PROFILE_TAG_MAX} 个</p>
          : <p className="mt-2 text-xs text-muted">保存后自动锁定，联网补全不再覆盖；留空表示清除这一项。</p>}
      </div>
    </Modal>
  )
}

interface TagFieldProps {
  tags: string[]
  /** 输入框里还没变成标签的文字 */
  text: string
  /** 连同输入中的文字一共几个 */
  count: number
  invalid: boolean
  readOnly: boolean
  onChange(tags: string[], text: string): void
}

/** 个人特点：输入分隔符或回车后变成标签，也可以点选常用词。 */
function TagField({ tags, text, count, invalid, readOnly, onChange }: TagFieldProps) {
  /** 并入已输完的词；放不下时留在输入框里，由外层提示 */
  const absorb = (done: string, rest: string) => {
    const next = mergeProfileTags(tags, done)
    if (next.length > PROFILE_TAG_MAX) onChange(tags, done + rest)
    else onChange(next, rest)
  }
  /** 最后一个分隔符之前的词已经输完 */
  const type = (value: string) => {
    const rest = value.split(PROFILE_TAG_SEPARATOR).pop()!
    absorb(value.slice(0, value.length - rest.length), rest)
  }
  const without = (tag: string) => tags.filter((t) => !sameTag(t, tag))
  return (
    <div role="group" aria-label="个人特点" className="mt-2.5">
      <div className="mb-1 flex justify-between text-xs">
        <span className="font-medium text-muted">个人特点 Tag</span>
        <span className={cx('tabular-nums', invalid ? 'text-danger' : 'text-faint')}>{count} / {PROFILE_TAG_MAX}</span>
      </div>
      <div className={cx('flex min-h-8 flex-wrap items-center gap-1 rounded-lg border bg-panel p-1 transition-colors focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/20',
        invalid ? 'border-danger' : 'border-line')}>
        {tags.map((tag) => (
          <span key={tag} className="inline-flex h-[22px] max-w-full items-center rounded-md bg-accent/[0.12] pl-2 text-xs text-accent">
            <span className="min-w-0 truncate">{tag}</span>
            <button type="button" aria-label={`去掉 ${tag}`} disabled={readOnly} onClick={() => onChange(without(tag), text)}
              className="mx-0.5 rounded p-0.5 opacity-60 hover:bg-hover hover:opacity-100"><X size={11} strokeWidth={2.4} aria-hidden /></button>
          </span>
        ))}
        <input value={text} aria-label="添加个人特点" aria-invalid={invalid} readOnly={readOnly} spellCheck={false}
          placeholder={tags.length ? '继续添加' : '用逗号、顿号或空格分隔'}
          // 输入法选词时的空格不算分隔
          onChange={(e) => ((e.nativeEvent as InputEvent).isComposing ? onChange(tags, e.target.value) : type(e.target.value))}
          onCompositionEnd={(e) => type(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || readOnly) return
            if (e.key === 'Enter' && text.trim()) {
              // 先变成标签，再按一次回车才保存
              e.preventDefault()
              e.stopPropagation()
              absorb(text, '')
            } else if (e.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1), '')
          }}
          className="h-[22px] min-w-[72px] flex-1 bg-transparent px-1.5 text-sm outline-none" />
      </div>
      <div role="group" aria-label="常用特点" className="mt-1.5 flex flex-wrap gap-1">
        {PROFILE_TAG_PRESETS.map((tag) => {
          const on = tags.some((t) => sameTag(t, tag))
          return (
            <button key={tag} type="button" aria-pressed={on} disabled={readOnly || (!on && count >= PROFILE_TAG_MAX)}
              onClick={() => onChange(on ? without(tag) : [...tags, tag], text)}
              className={cx('h-6 rounded-md px-2 text-xs transition-colors disabled:opacity-45', on ? 'bg-accent/[0.16] font-medium text-accent' : 'bg-hover text-muted hover:text-fg')}>{tag}</button>
          )
        })}
      </div>
    </div>
  )
}
