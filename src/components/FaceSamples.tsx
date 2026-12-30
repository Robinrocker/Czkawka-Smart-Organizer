import { Check, Split, Star, Trash2, X } from 'lucide-react'
import { useCallback, useRef, useState, type MouseEvent } from 'react'
import { useFileActions } from '../hooks/useFileActions'
import { sampleScore } from '../lib/faces'
import { cx, fmt, fmtMoment } from '../lib/utils'
import type { FaceSample } from '../types'
import { ContextMenu } from './ContextMenu'
import { fileMenu } from './MediaGrid'
import { FaceThumb } from './Thumb'
import { Button, Modal } from './ui'

interface FaceSamplesProps {
  faces: FaceSample[]
  more: boolean
  picked: ReadonlySet<number>
  onPicked(picked: ReadonlySet<number>): void
  onLoadMore(): void
  onSplit(faceIds: number[], newName: string): Promise<boolean>
  onDelete(faceIds: number[]): Promise<boolean>
  /** 有任务在运行，暂时不能删除 */
  busy: boolean
  /** 人物已命名：样本删光后人物仍保留 */
  named: boolean
  /** 当前头像；设置了目录范围时，是范围内实际显示的那一张 */
  coverFaceId: number | null
  onSetCover(faceId: number): Promise<boolean>
}

export function FaceSamples({ faces, more, picked, onPicked, onLoadMore, onSplit, onDelete, busy, named, coverFaceId, onSetCover }: FaceSamplesProps) {
  const actions = useFileActions()
  const [menu, setMenu] = useState<{ x: number; y: number; face: FaceSample }>()
  const closeMenu = useCallback(() => setMenu(undefined), [])
  const [newName, setNewName] = useState('')
  const [splitting, setSplitting] = useState(false)
  const [covering, setCovering] = useState(false)
  const [asking, setAsking] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const anchor = useRef<number>(undefined)
  // 刷新后已不属于这个人物的不再计入
  const chosen = faces.filter((f) => picked.has(f.faceId))
  const everything = !more && chosen.length === faces.length

  const pick = (e: MouseEvent, index: number) => {
    const next = new Set(picked)
    const from = e.shiftKey ? faces.findIndex((f) => f.faceId === anchor.current) : -1
    if (from >= 0) {
      for (const f of faces.slice(Math.min(from, index), Math.max(from, index) + 1)) next.add(f.faceId)
    } else {
      const { faceId } = faces[index]
      if (!next.delete(faceId)) next.add(faceId)
      anchor.current = faceId
    }
    onPicked(next)
  }
  const split = async () => {
    if (!chosen.length || everything || splitting || deleting) return
    setSplitting(true)
    if (await onSplit(chosen.map((f) => f.faceId), newName.trim())) {
      onPicked(new Set())
      setNewName('')
    }
    setSplitting(false)
  }
  const remove = async () => {
    setAsking(false)
    setDeleting(true)
    if (await onDelete(chosen.map((f) => f.faceId))) onPicked(new Set())
    setDeleting(false)
  }
  const setCover = async (faceId: number) => {
    setCovering(true)
    await onSetCover(faceId)
    setCovering(false)
  }

  return (
    <div className="relative h-full">
      <div data-scroll-root className="h-full overflow-y-auto">
        <p className="px-5 pt-3 text-xs text-muted">
          正面清晰的排在前面。勾选不是同一个人的人脸，拆分为新人物；误检的可以直接删除。这里列出全库的样本，不受目录范围限制。双击打开来源文件，按住 Shift 可连续勾选。
        </p>
        <div role="group" aria-label="人脸样本" className={cx('grid grid-cols-[repeat(auto-fill,minmax(116px,1fr))] gap-1.5 p-4', chosen.length > 0 && 'pb-24')}>
          {faces.map((face, index) => {
            const on = picked.has(face.faceId)
            const cover = face.faceId === coverFaceId
            // 与勾选按钮并列放在右上角，避免按钮套按钮
            const corner = 'absolute right-3 top-3 inline-flex h-5 items-center gap-0.5 rounded-md px-1.5 text-2xs font-medium'
            return (
              <div key={face.faceId} className="group relative">
                <button type="button" aria-pressed={on} title={face.fullPath}
                  aria-label={`${face.name}，${sampleScore(face)}${cover ? '，当前封面' : ''}`}
                  onClick={(e) => pick(e, index)}
                  onDoubleClick={() => actions.openItem(face)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({ x: e.clientX, y: e.clientY, face })
                  }}
                  className={cx('block w-full rounded-xl p-1.5 text-left transition-colors', on ? 'bg-accent/[0.16]' : 'group-hover:bg-hover')}>
                  <span className="relative block">
                    <FaceThumb path={face.thumbPath} retry={face} className={cx('aspect-square w-full rounded-lg', on && 'ring-2 ring-accent')} />
                    <span aria-hidden className={cx('absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full transition',
                      on ? 'bg-accent text-on-accent' : 'bg-black/45 text-white/80 opacity-0 ring-1 ring-inset ring-white/70 group-hover:opacity-100')}>
                      <Check size={12} strokeWidth={3} />
                    </span>
                    {face.frameSec > 0 && (
                      <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 px-1.5 text-2xs font-medium leading-5 tabular-nums text-white">{fmtMoment(face.frameSec)}</span>
                    )}
                  </span>
                  <span className="mt-1.5 block truncate text-2xs text-muted">{face.name}</span>
                  <span className="block text-2xs tabular-nums text-faint">{sampleScore(face)}</span>
                </button>
                {cover ? (
                  <span title="当前封面" className={cx(corner, 'pointer-events-none bg-accent text-on-accent')}><Star size={10} fill="currentColor" aria-hidden />封面</span>
                ) : (
                  <button type="button" disabled={covering} aria-label={`把 ${face.name} 设为封面`} onClick={() => void setCover(face.faceId)}
                    className={cx(corner, 'bg-black/70 text-white opacity-0 transition hover:bg-black/85 focus-visible:opacity-100 group-hover:opacity-100')}>
                    设为封面
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {more && (
          <div className="flex justify-center pb-24">
            <Button onClick={onLoadMore}>显示更多人脸</Button>
          </div>
        )}
      </div>
      {chosen.length > 0 && (
        <div role="toolbar" aria-label="拆分或删除人脸" className="pop-in absolute bottom-4 left-1/2 z-20 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-xl bg-raised p-1.5 shadow-pop">
          <span className="shrink-0 pl-2 text-xs tabular-nums text-muted">已选 <b className="font-semibold text-fg">{fmt(chosen.length)}</b> 张</span>
          <input value={newName} aria-label="新人物的名字" placeholder="新人物名字（可留空）" spellCheck={false}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void split()
            }}
            className="field h-8 !w-44 min-w-0" />
          <span title={everything ? '至少留下一张人脸；要给整个人物换名字，直接改名即可' : undefined}>
            <Button variant="primary" icon={Split} disabled={everything || splitting || deleting} onClick={() => void split()}>拆分为新人物</Button>
          </span>
          <span title={busy ? '任务运行中，结束后再删除' : undefined}>
            <Button variant="danger" icon={Trash2} disabled={busy || splitting || deleting} onClick={() => setAsking(true)}>删除误检样本 ({fmt(chosen.length)})</Button>
          </span>
          <Button variant="ghost" icon={X} aria-label="取消选中" title="取消选中（Esc）" onClick={() => onPicked(new Set())} />
        </div>
      )}
      {asking && (
        <Modal title={`删除 ${fmt(chosen.length)} 张误检样本？`} onClose={() => setAsking(false)}
          footer={<>
            <Button autoFocus onClick={() => setAsking(false)}>取消</Button>
            <Button variant="danger" className="bg-danger/10" disabled={busy} onClick={() => void remove()}>确认删除</Button>
          </>}>
          <p>仅从人脸库删除这 {fmt(chosen.length)} 张样本，<b className="font-semibold">不会删除来源视频或图片</b>。删除后无法撤销。</p>
          {everything && (
            <p className="mt-2 text-src-plot">
              {named ? '这是该人物的全部样本。删除后，已命名且仍有关联作品的人物会继续保留在人物墙上。' : '这是该人物的全部样本。删除后，这个未命名人物会一并移除。'}
            </p>
          )}
        </Modal>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={fileMenu(menu.face, actions, '打开来源文件')} onClose={closeMenu} />}
    </div>
  )
}
