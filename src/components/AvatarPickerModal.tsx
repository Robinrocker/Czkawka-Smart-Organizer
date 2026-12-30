import { Check, ImageDown, RefreshCw, Square, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AiTaskState } from '../hooks/useAiTask'
import { useFileActions } from '../hooks/useFileActions'
import { api } from '../lib/ipc'
import { cx } from '../lib/utils'
import type { FacePerson, SearchPersonAvatarsResult, WebAvatarCandidate } from '../types'
import { FaceThumb } from './Thumb'
import { Button, Dialog, EmptyState } from './ui'

interface AvatarPickerModalProps {
  person: FacePerson
  ai: AiTaskState
  /** 设为头像并提示结果，返回是否成功 */
  onApply(candidate: WebAvatarCandidate): Promise<boolean>
  onClose(): void
}

const LIMIT = 8
/** 关键词没改就点「换一批」时依次换用，同样的词只会搜到同一批 */
const KEYWORDS = ['近照', '写真', '生活照']
/** 余弦相似度可能略小于 0 */
const percent = (value: number) => `${Math.round(Math.max(0, value) * 100)}%`

/** 联网搜几张备选头像，由用户挑一张作封面。搜索只读，点「设为头像并锁定」后才写入。 */
export function AvatarPickerModal({ person, ai, onApply, onClose }: AvatarPickerModalProps) {
  const { attempt } = useFileActions()
  const { personId, name } = person
  const [draft, setDraft] = useState('')
  /** 最近一次搜成功的关键词 */
  const [searched, setSearched] = useState<string>()
  const [candidates, setCandidates] = useState<WebAvatarCandidate[]>([])
  const [pickedId, setPickedId] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  // 打开即搜索，首帧就显示加载态
  const [searching, setSearching] = useState(true)
  const [saving, setSaving] = useState(false)
  const picked = candidates.find((c) => c.id === pickedId)
  const locked = searching || saving

  const search = async (extra: string) => {
    setNote('')
    setError('')
    setSearching(true)
    const result = await ai.track<SearchPersonAvatarsResult>('avatar_search',
      () => api.searchPersonAvatars({ personId, limit: LIMIT, ...(extra && { queryExtra: extra }) }),
      (message) => ({ ok: false, personId, name, candidates: [], summary: '', error: message }))
    setSearching(false)
    // 取消或失败时，上一批仍可继续挑
    if (!result.ok) {
      if (result.cancelled) setNote('已取消搜索。')
      else setError(result.error || result.summary || '搜索失败')
      return
    }
    setSearched(extra)
    setCandidates(result.candidates)
    setPickedId(result.candidates[0]?.id ?? '')
    setNote(result.summary)
  }
  const begin = useRef(search)
  begin.current = search
  useEffect(() => {
    // 延后一拍：开发模式会重复执行副作用，搜索只应启动一次
    const timer = setTimeout(() => void begin.current(''))
    return () => clearTimeout(timer)
  }, [])

  const another = () => {
    if (locked) return
    let extra = draft.trim()
    if (extra === searched) extra = KEYWORDS[(KEYWORDS.indexOf(extra) + 1) % KEYWORDS.length]
    setDraft(extra)
    void search(extra)
  }
  const cancel = () => void attempt('取消搜索', ai.cancel)
  const close = () => {
    if (searching) cancel()
    onClose()
  }
  const apply = async () => {
    if (!picked || locked) return
    setSaving(true)
    if (await onApply(picked)) onClose()
    else setSaving(false)
  }

  const { message, percent: progress = null, cancelling } = ai.running ?? {}
  const body = () => {
    if (searching) {
      return (
        <div aria-hidden className="grid grid-cols-4 gap-2">
          {Array.from({ length: LIMIT }, (_, i) => (
            <div key={i} className="p-2.5">
              <div className="shimmer aspect-square rounded-full" />
              <div className="shimmer mx-auto mt-2 h-8 w-20 rounded-md" />
            </div>
          ))}
        </div>
      )
    }
    if (candidates.length) {
      return (
        <fieldset disabled={saving} className="min-w-0">
          <legend className="sr-only">备选头像</legend>
          <div className="grid grid-cols-4 gap-2">
            {candidates.map((c, i) => {
              const on = c.id === pickedId
              const similarity = c.similarity === null ? '无法比对相似度' : `相似度 ${percent(c.similarity)}`
              const quality = `清晰 ${percent(c.quality)}`
              return (
                <label key={c.id} title={c.title || undefined}
                  className={cx('relative block rounded-xl p-2.5 text-center transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent',
                    on ? 'bg-accent/[0.16]' : 'hover:bg-hover')}>
                  <input type="radio" name="avatar-candidate" value={c.id} checked={on} onChange={() => setPickedId(c.id)}
                    aria-label={`备选头像 ${i + 1}，${similarity}，${quality}`} className="sr-only" />
                  <span className="relative block">
                    <img src={c.dataUrl} alt="" draggable={false}
                      className={cx('aspect-square w-full rounded-full bg-hover object-cover shadow-card', on && 'ring-[3px] ring-accent')} />
                    {on && (
                      <span aria-hidden className="absolute right-[7%] top-[7%] flex h-6 w-6 items-center justify-center rounded-full bg-accent text-on-accent shadow-card">
                        <Check size={14} strokeWidth={3} />
                      </span>
                    )}
                  </span>
                  <span className="mt-2 block text-xs font-medium tabular-nums">{similarity}</span>
                  <span className="block text-2xs tabular-nums text-muted">{quality}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
      )
    }
    if (error) {
      return (
        <EmptyState icon={TriangleAlert} title="搜索备选头像失败" text={error}>
          <Button variant="primary" onClick={() => void search(draft.trim())}>重试</Button>
        </EmptyState>
      )
    }
    return (
      <EmptyState icon={ImageDown} title="没有备选头像" text={note || '换个关键词再试。'}>
        <Button onClick={another}>{searched === undefined ? '重新搜索' : '换一批'}</Button>
      </EmptyState>
    )
  }

  return (
    <Dialog label={`为「${name}」挑选头像`} onClose={close} className="pop-in m-auto w-[min(680px,calc(100vw-48px))] max-w-none overflow-hidden rounded-2xl">
      <div className="flex h-[min(690px,calc(100vh-48px))] flex-col">
        <header className="space-y-3 border-b border-line px-5 pb-3 pt-4">
          <div className="flex items-center gap-3">
            <FaceThumb path={person.coverThumbPath} className="h-10 w-10 rounded-full" />
            <div className="min-w-0 flex-1">
              <h2 title={name} className="truncate text-base font-semibold">为「{name}」挑选头像</h2>
              <p className="text-xs text-faint">支持 Serper / Tavily（优先 Serper，额度用尽自动切换 Tavily）。初次搜索仅发送演员名，换一批时会一并发送补充关键词。</p>
            </div>
            <Button variant="ghost" icon={X} aria-label="关闭" onClick={close} className="-mr-2 self-start" />
          </div>
          <div className="flex items-center gap-2">
            <input value={draft} aria-label="补充关键词" placeholder="补充关键词（可选），如 近照、写真、生活照" spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && another()}
              className="field h-8 min-w-0 flex-1" />
            <Button icon={RefreshCw} disabled={locked} onClick={another} title="按补充关键词重新搜索；关键词没改时自动换一个">换一批</Button>
          </div>
        </header>

        <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-5 text-xs">
          {searching ? (
            <div role="status" className="flex min-w-0 flex-1 items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-muted">{cancelling ? '正在取消…' : message ?? '正在准备…'}</span>
              <span className="h-1.5 w-32 shrink-0 overflow-hidden rounded-full bg-hover">
                <span className={cx('block h-full rounded-full bg-accent', progress === null ? 'indeterminate w-1/3' : 'transition-[width] duration-300')}
                  style={progress === null ? undefined : { width: `${progress}%` }} />
              </span>
              <Button variant="danger" icon={Square} disabled={cancelling} onClick={cancel} className="!h-7">取消</Button>
            </div>
          ) : candidates.length > 0 && (
            <>
              {error
                ? <p role="alert" title={error} className="min-w-0 flex-1 truncate text-danger">搜索失败：{error}</p>
                : <p role="status" title={note} className="min-w-0 flex-1 truncate text-muted">{note}</p>}
              <span className="shrink-0 text-faint">可能混有他人，请核对是本人</span>
            </>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{body()}</div>

        <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button onClick={close}>关闭</Button>
          <Button variant="primary" disabled={locked || !picked} onClick={() => void apply()}>{saving ? '正在保存…' : '设为头像并锁定'}</Button>
        </footer>
      </div>
    </Dialog>
  )
}
