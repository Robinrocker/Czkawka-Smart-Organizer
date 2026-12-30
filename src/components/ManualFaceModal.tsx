import { Check, ChevronDown, Film, RefreshCw, ScanFace, Sparkles, Square, Star, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AiTaskState } from '../hooks/useAiTask'
import { useFileActions } from '../hooks/useFileActions'
import { usePref } from '../hooks/usePref'
import { BURST_RADIUS, CLEAR_QUALITY, personLabel, sampleScore } from '../lib/faces'
import { api } from '../lib/ipc'
import { cx, errorText, fmt, fmtDuration, fmtMoment } from '../lib/utils'
import type { CommitManualFacesRequest, ExtractFaceCandidatesRequest, ExtractFaceCandidatesResult, FacePerson, ManualFaceCandidate, MediaItem } from '../types'
import { FrameScrubber } from './FrameScrubber'
import { useToast } from './Toast'
import { Button, Dialog, EmptyState, Segmented } from './ui'

interface ManualFaceModalProps {
  person: FacePerson
  /** 直接从这部视频开始；不指定时用第一部关联视频 */
  video?: MediaItem
  roots: string[] | null
  ai: AiTaskState
  /** 写入并提示结果，返回是否成功 */
  onCommit(request: Omit<CommitManualFacesRequest, 'personId'>): Promise<boolean>
  onClose(): void
}

type Source = 'linked' | 'path'

const FRAMES = ['12', '24'].map((value) => ({ value, label: `${value} 帧` }))
const GENDER = ['女', '男']
const baseName = (path: string) => path.split(/[\\/]/).pop() || path
/** 资源管理器「复制文件地址」会带上引号 */
const cleanPath = (text: string) => text.trim().replace(/^["“](.*)["”]$/, '$1').trim()

/** 从视频里抽帧，肉眼挑出这个人物的脸加入样本。抽帧只读，点「加入」后才写入人脸库。 */
export function ManualFaceModal({ person, video, roots, ai, onCommit, onClose }: ManualFaceModalProps) {
  const notify = useToast()
  const { attempt } = useFileActions()
  const label = personLabel(person)
  const [source, setSource] = useState<Source>('linked')
  const [videos, setVideos] = useState<MediaItem[] | undefined>(video && [video])
  const [listError, setListError] = useState('')
  const [draft, setDraft] = useState('')
  const [frames, setFrames] = useState('12')
  const [autoExpand, setAutoExpand] = usePref('faceAutoExpand', true)
  const [burst, setBurst] = usePref('faceBurst', true)
  /** 滑块位置，秒；没拖动过时停在正中 */
  const [position, setPosition] = useState<number>()

  /** 正在处理的视频；候选与勾选都只属于它 */
  const [path, setPath] = useState('')
  const [measured, setMeasured] = useState(0)
  // 抽帧完成前先用媒体库里记录的时长
  const duration = measured || videos?.find((v) => v.fullPath === path)?.duration || 0
  const at = Math.min(position ?? duration / 2, duration)
  const [candidates, setCandidates] = useState<ManualFaceCandidate[]>([])
  /** 按勾选先后排列，第一张用作封面 */
  const [picked, setPicked] = useState<string[]>([])
  // 重抽期间仍可勾选，完成时以最新的勾选为准
  const latestPicked = useRef(picked)
  latestPicked.current = picked
  const started = useRef(false)
  const [note, setNote] = useState('')
  /** 本轮查看的画面数与抽帧轮数 */
  const [effort, setEffort] = useState<Pick<ExtractFaceCandidatesResult, 'framesChecked' | 'roundsUsed'>>({})
  const [error, setError] = useState('')
  const [extracting, setExtracting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [setCover, setSetCover] = useState(person.coverFaceId === null)

  const extract = async (request: ExtractFaceCandidatesRequest) => {
    started.current = true
    const sameVideo = request.path === path
    if (!sameVideo) {
      if (picked.length) notify('info', `已换到另一个视频，之前勾选的 ${fmt(picked.length)} 张没有加入`)
      setPath(request.path)
      setMeasured(0)
      setPosition(undefined)
      setCandidates([])
      setPicked([])
    }
    setNote('')
    setEffort({})
    setError('')
    setExtracting(true)
    const result = await ai.track<ExtractFaceCandidatesResult>('face_extract', () => api.extractFaceCandidates(request),
      (message) => ({ ok: false, path: request.path, duration: 0, candidates: [], summary: '', error: message }))
    setExtracting(false)
    if (!result.ok) {
      if (result.cancelled) setNote('已取消抽帧。')
      else setError(result.error || result.summary || '抽帧失败')
      return
    }
    if (result.duration > 0) setMeasured(result.duration)
    const fresh = new Set(result.candidates.map((c) => c.id))
    setCandidates((old) => {
      const kept = old.filter((c) => !fresh.has(c.id))
      // 指定时间点是追加；重抽只留下已勾选的
      if (request.timestamps) return [...result.candidates, ...kept]
      return sameVideo ? [...kept.filter((c) => latestPicked.current.includes(c.id)), ...result.candidates] : result.candidates
    })
    setNote(result.summary)
    setEffort(result)
  }
  const sample = (target: string, count = frames) => void extract({ path: target, maxFrames: Number(count), autoExpand })
  const extractAt = (seconds: number) => {
    if (path && !extracting && !saving) void extract({ path, timestamps: [seconds], ...(burst && { burstRadius: BURST_RADIUS }) })
  }

  const begin = useRef(sample)
  begin.current = sample
  useEffect(() => {
    let live = true
    // 延后一拍：开发模式会重复执行副作用，抽帧只应启动一次
    const timer = video && setTimeout(() => begin.current(video.fullPath))
    api.personMedia({ personId: person.personId, roots }).then(({ items }) => {
      if (!live) return
      const list = items.filter((i) => i.fileType === 'video')
      if (video && !list.some((v) => v.fullPath === video.fullPath)) list.unshift(video)
      setVideos(list)
      if (!list.length) setSource('path')
      else if (!started.current && !video) begin.current(list[0].fullPath)
    }, (err) => {
      if (!live) return
      setListError(errorText(err))
      if (video) return
      setVideos([])
      setSource('path')
    })
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [])

  const openPath = () => {
    const target = cleanPath(draft)
    if (target && !extracting && !saving) sample(target)
  }
  const toggle = (id: string) => setPicked((old) => (old.includes(id) ? old.filter((x) => x !== id) : [...old, id]))
  const clear = candidates.filter((c) => c.quality >= CLEAR_QUALITY)
  const allClear = clear.length > 0 && clear.every((c) => picked.includes(c.id))
  const cancel = () => void attempt('取消抽帧', ai.cancel)
  const close = () => {
    if (extracting) cancel()
    onClose()
  }
  const commit = async () => {
    setSaving(true)
    // 封面取第一张，按勾选先后提交
    const chosen = picked.map((id) => candidates.find((c) => c.id === id)!)
    if (await onCommit({ path, candidates: chosen, setCover })) onClose()
    else setSaving(false)
  }

  const locked = extracting || saving
  const { message, percent = null, cancelling } = ai.running ?? {}
  const body = () => {
    if (candidates.length) {
      return (
        <div role="group" aria-label="候选人脸" className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1.5">
          {candidates.map((face) => {
            const order = picked.indexOf(face.id)
            const on = order >= 0
            const cover = setCover && order === 0
            const gender = GENDER[face.gender ?? -1] ?? '性别未知'
            return (
              <button key={face.id} type="button" aria-pressed={on} disabled={saving} onClick={() => toggle(face.id)}
                aria-label={`${fmtMoment(face.frameSec)} 的人脸，${sampleScore(face)}，${gender}${cover ? '，将设为封面' : ''}`}
                className={cx('group rounded-xl p-1.5 text-left transition-colors', on ? 'bg-accent/[0.16]' : 'hover:bg-hover')}>
                <span className="relative block">
                  <img src={face.dataUrl} alt="" draggable={false} className={cx('aspect-square w-full rounded-lg bg-hover object-cover', on && 'ring-2 ring-accent')} />
                  <span aria-hidden className={cx('absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full transition',
                    on ? 'bg-accent text-on-accent' : 'bg-black/45 text-white/80 opacity-0 ring-1 ring-inset ring-white/70 group-hover:opacity-100')}>
                    <Check size={12} strokeWidth={3} />
                  </span>
                  {cover && (
                    <span className="absolute right-1.5 top-1.5 inline-flex h-5 items-center gap-0.5 rounded-md bg-accent px-1.5 text-2xs font-medium text-on-accent">
                      <Star size={10} fill="currentColor" aria-hidden />封面
                    </span>
                  )}
                  <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 px-1.5 text-2xs font-medium leading-5 tabular-nums text-white">{fmtMoment(face.frameSec)}</span>
                </span>
                <span className="mt-1 flex justify-between gap-1 text-2xs tabular-nums text-muted">
                  <span>清晰度 {Math.round((face.quality || face.detScore) * 100)}%</span>
                  <span className="text-faint">{gender === '性别未知' ? '未知' : gender}</span>
                </span>
              </button>
            )
          })}
        </div>
      )
    }
    if (extracting) {
      return (
        <div aria-hidden className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1.5">
          {Array.from({ length: 14 }, (_, i) => <div key={i} className="p-1.5"><div className="shimmer aspect-square rounded-lg" /></div>)}
        </div>
      )
    }
    if (error) {
      return (
        <EmptyState icon={TriangleAlert} title="抽帧失败" text={error}>
          <Button variant="primary" onClick={() => sample(path)}>重试</Button>
        </EmptyState>
      )
    }
    if (path) {
      return (
        <EmptyState icon={ScanFace} title="没有候选人脸" text={note || '把上方的滑块拖到人物出现的位置再抽取，或换一种帧数。'}>
          <Button onClick={() => sample(path)}>重新抽帧</Button>
        </EmptyState>
      )
    }
    if (!videos) return null
    return (
      <EmptyState icon={Film} title={listError ? '读取关联视频失败' : '还没有关联视频'}
        text={listError || '在上方粘贴一部本地视频的完整路径，就能从中抽帧挑选人脸。'} />
    )
  }

  return (
    <Dialog label="手动抽帧提取人脸" onClose={close} className="pop-in m-auto w-[min(940px,calc(100vw-48px))] max-w-none overflow-hidden rounded-2xl">
      <div className="flex h-[min(780px,calc(100vh-48px))] flex-col">
        <header className="space-y-2.5 border-b border-line px-5 pb-3 pt-4">
          <div className="flex items-center gap-3">
            <h2 className="min-w-0 flex-1 truncate text-base font-semibold">手动抽帧提取人脸 · {label}</h2>
            <Button variant="ghost" icon={X} aria-label="关闭" onClick={close} className="-mr-2" />
          </div>
          <div className="flex items-center gap-2">
            <Segmented<Source> label="视频来源" value={source} onChange={setSource}
              options={[{ value: 'linked', label: `关联视频${videos ? ` (${fmt(videos.length)})` : ''}` }, { value: 'path', label: '粘贴路径' }]} />
            {source === 'linked' ? (
              <div className="relative min-w-0 flex-1">
                <select value={videos?.some((v) => v.fullPath === path) ? path : ''} disabled={locked || !videos?.length} aria-label="选择关联视频" title={path || undefined}
                  onChange={(e) => sample(e.target.value)}
                  className="h-8 w-full appearance-none truncate rounded-lg border border-line bg-panel/80 pl-3 pr-7 text-sm transition hover:bg-hover disabled:opacity-60">
                  <option value="" disabled className="bg-raised text-fg">{!videos ? '正在读取关联视频…' : videos.length ? '选择一部关联视频' : '没有关联视频'}</option>
                  {videos?.map((v) => (
                    <option key={v.contentKey} value={v.fullPath} className="bg-raised text-fg">{[v.name, fmtDuration(v.duration)].filter(Boolean).join(' · ')}</option>
                  ))}
                </select>
                <ChevronDown size={14} className="pointer-events-none absolute right-2 top-[9px] text-faint" aria-hidden />
              </div>
            ) : (
              <>
                <input value={draft} aria-label="本地视频路径" placeholder="粘贴本地视频的完整路径，如 D:\视频\示例.mp4" spellCheck={false}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && openPath()}
                  className="field h-8 min-w-0 flex-1" />
                <Button variant="primary" disabled={locked || !cleanPath(draft)} onClick={openPath}>开始抽帧</Button>
              </>
            )}
          </div>
          {path && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <p title={path} className="min-w-[180px] flex-1 truncate text-sm">
                <span className="font-medium">{baseName(path)}</span>
                <span className="ml-2 text-xs tabular-nums text-faint">{duration > 0 ? `总时长 ${fmtDuration(duration)}` : '时长未知'}</span>
              </p>
              <fieldset disabled={locked} className="min-w-0 transition disabled:opacity-60">
                <Segmented label="重抽帧数" value={frames} options={FRAMES}
                  onChange={(value) => {
                    if (value === frames) return
                    setFrames(value)
                    sample(path, value)
                  }} />
              </fieldset>
              <label title="首轮均匀抽帧没有清晰正脸时，自动在空档处补抽，抓到就停" className="flex shrink-0 items-center gap-1.5 text-xs">
                <input type="checkbox" checked={autoExpand} onChange={(e) => setAutoExpand(e.target.checked)} className="accent-accent" />
                <span>未抓到清晰脸时自动加密重抽（<span className="tabular-nums">{frames === '12' ? '12→24→48' : '24→48'}</span> 帧）</span>
              </label>
              <Button icon={RefreshCw} aria-label="重新均匀抽帧" title="按左侧的帧数重新均匀抽帧，已勾选的保留" disabled={locked} onClick={() => sample(path)} />
            </div>
          )}
          {path && (
            <FrameScrubber duration={duration} at={at} burst={burst} locked={locked} extracting={extracting} candidates={candidates}
              onAt={setPosition} onBurst={setBurst} onExtract={extractAt} />
          )}
        </header>

        <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-5 text-xs">
          {extracting ? (
            <div role="status" className="flex min-w-0 flex-1 items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-muted">{cancelling ? '正在取消…' : message ?? '正在准备…'}</span>
              <span className="h-1.5 w-40 shrink-0 overflow-hidden rounded-full bg-hover">
                <span className={cx('block h-full rounded-full bg-accent', percent === null ? 'indeterminate w-1/3' : 'transition-[width] duration-300')}
                  style={percent === null ? undefined : { width: `${percent}%` }} />
              </span>
              <Button variant="danger" icon={Square} disabled={cancelling} onClick={cancel} className="!h-7">取消</Button>
            </div>
          ) : (
            <>
              {effort.framesChecked !== undefined && (
                <span className="shrink-0 rounded-md bg-hover px-2 py-0.5 font-medium tabular-nums">
                  本轮检查 {fmt(effort.framesChecked)} 帧{effort.roundsUsed !== undefined && ` · ${effort.roundsUsed} 轮`}
                </span>
              )}
              {error && candidates.length > 0
                ? <p role="alert" className="min-w-0 flex-1 truncate text-danger" title={error}>抽帧失败：{error}</p>
                : <p role="status" title={note} className="min-w-0 flex-1 truncate text-muted">{candidates.length > 0 && note}</p>}
              {candidates.length > 0 && (
                <>
                  <span className="shrink-0 text-faint">画面里可能有其他人，请逐张核对</span>
                  <Button icon={Sparkles} disabled={saving || !clear.length} className="!h-7 !px-2.5 text-xs" title={`勾选清晰度不低于 ${CLEAR_QUALITY * 100}% 的人脸`}
                    onClick={() => setPicked((old) => (allClear ? old.filter((id) => !clear.some((c) => c.id === id)) : [...new Set([...old, ...clear.map((c) => c.id)])]))}>
                    {allClear ? '取消清晰脸' : '全选清晰脸'} ({fmt(clear.length)})
                  </Button>
                </>
              )}
            </>
          )}
        </div>

        <div data-scroll-root className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{body()}</div>

        <footer className="flex items-center gap-3 border-t border-line px-5 py-3">
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <input type="checkbox" checked={setCover} disabled={saving} onChange={(e) => setSetCover(e.target.checked)} className="accent-accent" />
            <span className="min-w-0 truncate">同时将第一张选中脸设为人物封面（并锁定）</span>
          </label>
          <Button onClick={close}>关闭</Button>
          <Button variant="primary" disabled={locked || !picked.length} onClick={() => void commit()}>
            {saving ? '正在加入…' : <><span className="max-w-[220px] truncate">加入「{label}」</span>(已选 {fmt(picked.length)} 张)</>}
          </Button>
        </footer>
      </div>
    </Dialog>
  )
}
