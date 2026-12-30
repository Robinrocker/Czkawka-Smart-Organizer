import { Check, FolderOpen, Search, UserRound } from 'lucide-react'
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { useDebounced } from '../hooks/useDebounced'
import { api } from '../lib/ipc'
import { cx, errorText, fmt, splitActors } from '../lib/utils'
import type { ActorStat, BatchAssignActorRequest, MediaItem } from '../types'
import { Button, Modal, Segmented } from './ui'

/** 一次最多列出的演员，更多时继续输入缩小范围 */
const LIMIT = 100

const MODES = [
  { value: 'append', label: '追加到原演员列表', note: '保留合演，简繁去重' },
  { value: 'replace', label: '替换原演员', note: '清除旧脏数据' },
] as const

/** 资源管理器的「复制为路径」会带上引号 */
const cleanPath = (text: string) => text.trim().replace(/^["“]+|["”]+$/g, '').trim()
const isAbsolute = (path: string) => /^([a-z]:[\\/]|\\\\|\/)/i.test(path)

interface AssignActorDialogProps {
  items: MediaItem[]
  /** 默认按目录标记 */
  byFolder: boolean
  actors: ActorStat[]
  /** 人脸库里已命名的人物 */
  personNames: ReadonlySet<string>
  onClose(): void
  /** 成功后由外层关闭弹窗；失败时已提示原因 */
  onSubmit(req: BatchAssignActorRequest): Promise<void>
}

export function AssignActorDialog({ items, byFolder, actors, personNames, onClose, onSubmit }: AssignActorDialogProps) {
  const [source, setSource] = useState<'selected' | 'folder'>(byFolder || !items.length ? 'folder' : 'selected')
  const [path, setPath] = useState('')
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<'append' | 'replace'>('append')
  const [lockManual, setLockManual] = useState(true)
  const [picking, setPicking] = useState(false)
  const [pathError, setPathError] = useState('')
  const [saving, setSaving] = useState(false)

  // ---- 目录：先数一数会影响多少文件，避免粘错路径
  const folder = cleanPath(path)
  const settled = useDebounced(folder, 300)
  const [counted, setCounted] = useState<{ folder: string; count?: number; error?: string }>()
  useEffect(() => {
    if (source !== 'folder' || !isAbsolute(settled)) return
    let live = true
    api.stats([settled]).then(
      (s) => live && setCounted({ folder: settled, count: s.totalImages + s.totalVideos }),
      (err) => live && setCounted({ folder: settled, error: errorText(err) }),
    )
    return () => {
      live = false
    }
  }, [source, settled])
  const checked = counted?.folder === folder ? counted : undefined
  const browse = async () => {
    setPicking(true)
    setPathError('')
    try {
      const picked = await api.pickFolder()
      if (picked) setPath(picked)
    } catch (err) {
      setPathError(`选择文件夹失败：${errorText(err)}`)
    } finally {
      setPicking(false)
    }
  }

  // ---- 演员：媒体库里的在前，按作品数排；只在人脸库里有的排在后面
  const people = useMemo(() => {
    const known = new Set(actors.map((a) => a.actor))
    return [...actors, ...[...personNames].filter((name) => !known.has(name)).map((actor) => ({ actor, count: 0 }))]
  }, [actors, personNames])
  const names = splitActors(draft)
  const name = names.length === 1 ? names[0] : ''
  const needle = draft.trim().toLowerCase()
  const hits = useMemo(() => people.filter((p) => p.actor.toLowerCase().includes(needle)), [people, needle])
  const exists = people.some((p) => p.actor === name)

  const target = source === 'selected' ? items.length > 0 : !!checked && checked.count !== 0
  const ready = target && !!name && !saving
  const submit = async () => {
    if (!ready) return
    setSaving(true)
    // 后端会把两种来源合并处理，只传当前选中的这一种
    await onSubmit({ ...(source === 'selected' ? { contentKeys: items.map((i) => i.contentKey) } : { folderPath: folder }), actor: name, mode, lockManual })
    setSaving(false)
  }
  const onNameKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    // 只输入了一半的名字不能直接提交：唯一匹配先选中，新名字要点按钮确认
    if (exists) void submit()
    else if (needle && hits.length === 1) setDraft(hits[0].actor)
  }

  const folderHint = () => {
    if (pathError) return <span className="text-danger">{pathError}</span>
    if (!folder) return '该目录及子目录下所有已索引的图片与视频都会标记到这位演员'
    if (!isAbsolute(folder)) return <span className="text-danger">请输入完整路径，如 D:\影片\某位演员</span>
    if (!checked) return '正在统计已索引的文件…'
    if (checked.error) return <span className="text-danger">统计失败：{checked.error}</span>
    if (!checked.count) return <span className="text-danger">这个目录下没有已索引的文件</span>
    return <>该目录及子目录下已索引 <b className="font-semibold text-fg">{fmt(checked.count)}</b> 个文件，将全部标记</>
  }
  const count = source === 'selected' ? items.length : checked?.count

  return (
    <Modal wide title="标记到演员" onClose={onClose}
      footer={<>
        <Button onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={!ready} onClick={() => void submit()} className="min-w-0 max-w-[360px] !shrink">
          <span className="truncate">{saving ? '正在标记…' : name && count ? `将 ${fmt(count)} 个文件标记到「${name}」` : '标记'}</span>
        </Button>
      </>}>
      <div className="flex">
        <Segmented<'selected' | 'folder'> label="目标来源" value={source} onChange={setSource}
          options={[
            ...(items.length ? [{ value: 'selected' as const, label: `当前已选文件 (${fmt(items.length)})` }] : []),
            { value: 'folder', label: '指定文件夹路径' },
          ]} />
      </div>
      {source === 'selected' ? (
        <p className="mt-2 truncate text-xs text-muted" title={items.slice(0, 20).map((i) => i.name).join('\n')}>
          {items[0].name}{items.length > 1 && ` 等 ${fmt(items.length)} 个文件`}
        </p>
      ) : (
        <>
          <div className="mt-2 flex gap-2">
            <input value={path} aria-label="文件夹路径" placeholder="粘贴目录路径，或点右侧选择" spellCheck={false}
              onChange={(e) => {
                setPath(e.target.value)
                setPathError('')
              }} className="field h-9 min-w-0 flex-1 font-mono text-xs" />
            <Button icon={FolderOpen} disabled={picking} onClick={() => void browse()} className="!h-9">选择文件夹</Button>
          </div>
          <p role="status" className="mt-1.5 text-xs tabular-nums text-muted">{folderHint()}</p>
        </>
      )}

      <div className="relative mt-3">
        <Search size={14} className="pointer-events-none absolute left-2.5 top-[11px] text-faint" aria-hidden />
        <input value={draft} aria-label="演员" placeholder="搜索已有演员，或输入新演员名" spellCheck={false}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={onNameKey} className="field h-9 pl-8" />
      </div>
      <div role="listbox" aria-label="已有演员" className="mt-2 h-40 overflow-y-auto rounded-xl border border-line p-1">
        {hits.slice(0, LIMIT).map(({ actor, count }) => {
          const active = actor === name
          return (
            <button key={actor} type="button" role="option" aria-selected={active} onClick={() => setDraft(active ? '' : actor)}
              className={cx('flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left -outline-offset-2', active ? 'bg-accent/[0.14] text-accent' : 'hover:bg-hover')}>
              <UserRound size={14} className={cx('shrink-0', !active && 'text-faint')} aria-hidden />
              <span className="min-w-0 truncate" title={actor}>{actor}</span>
              <span className="ml-auto shrink-0 text-xs tabular-nums text-muted">{count ? `${fmt(count)} 部` : '仅人脸库'}</span>
              {active && <Check size={14} className="shrink-0" aria-hidden />}
            </button>
          )
        })}
        {hits.length > LIMIT && <p className="px-2 py-1.5 text-xs text-muted">还有 {fmt(hits.length - LIMIT)} 位，继续输入可缩小范围。</p>}
        {!hits.length && <p className="px-2 py-6 text-center text-xs text-muted">{people.length ? '没有匹配的已有演员' : '还没有演员资料，直接输入名字即可'}</p>}
      </div>
      <p role="status" className={cx('mt-1.5 min-h-[18px] text-xs', names.length > 1 ? 'text-danger' : 'text-muted')}>
        {names.length > 1 ? '一次只能标记一位演员，名字里不能有顿号、逗号或斜杠' : name && !exists && <>「<b className="font-medium text-fg">{name}</b>」不在已有演员里，将作为新演员名写入</>}
      </p>

      <div role="radiogroup" aria-label="写入模式" className="mt-1.5 grid grid-cols-2 gap-2">
        {MODES.map(({ value, label, note }) => (
          <label key={value} className={cx('flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2', mode === value ? 'border-accent bg-accent/[0.08]' : 'border-line hover:bg-hover')}>
            <input type="radio" name="assign-mode" checked={mode === value} onChange={() => setMode(value)} className="mt-[3px] shrink-0 accent-accent" />
            <span className="min-w-0"><span className="block">{label}</span><span className="block text-xs text-muted">{note}</span></span>
          </label>
        ))}
      </div>
      <label className="mt-2.5 flex items-center gap-2">
        <input type="checkbox" checked={lockManual} onChange={(e) => setLockManual(e.target.checked)} className="shrink-0 accent-accent" />
        同时锁定人工编辑（防止被 AI 覆盖）
      </label>
      <p className={cx('mt-2 text-xs', mode === 'replace' ? 'text-src-plot' : 'text-muted')}>
        {mode === 'replace' ? '原有演员会被全部清除，只留下这一位，无法撤销；已人工锁定的文件也会改写。' : '已人工锁定的文件同样会追加。'}
      </p>
    </Modal>
  )
}
