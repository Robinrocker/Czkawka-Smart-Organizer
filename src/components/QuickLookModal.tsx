import {
  ChevronLeft, ChevronRight, ExternalLink, FileQuestion, FolderOpen, Grid3x3, Image as ImageIcon, LoaderCircle, Maximize, Play,
  TriangleAlert, X, ZoomIn, ZoomOut,
} from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useLazySrc } from '../hooks/useLazySrc'
import { usePreview } from '../hooks/usePreview'
import { mediaThumbs } from '../lib/thumbs'
import { cx, fmt, fmtDuration, fmtResolution, fmtSize } from '../lib/utils'
import type { MediaItem } from '../types'
import { Button, Dialog, EmptyState } from './ui'

const MAX_SCALE = 4
const STEP = 1.25
/** 画面与边缘的留白 */
const GAP = 24
const TAGS = 5

interface QuickLookModalProps {
  /** 当前列表，←/→ 在其中切换 */
  items: MediaItem[]
  /** 列表总数，可能还有没加载的 */
  total: number
  item: MediaItem
  /** 关闭后把焦点还给列表 */
  returnFocus: RefObject<HTMLElement | null>
  onChange(item: MediaItem): void
  onLoadMore?(): void
  onOpen(item: MediaItem): void
  onReveal(item: MediaItem): void
  onClose(): void
}

/** 以适应窗口为 100%；x、y 是相对画面中心的平移，单位为屏幕像素 */
interface View {
  key: string
  scale: number
  x: number
  y: number
}

const limit = (value: number, max: number) => Math.min(max, Math.max(-max, value))

export function QuickLookModal({ items, total, item: opened, returnFocus, onChange, onLoadMore, onOpen, onReveal, onClose }: QuickLookModalProps) {
  // ---- 在列表中的位置：后台刷新后这一项可能已不在列表里，沿用原来的位置
  const found = items.findIndex((i) => i.contentKey === opened.contentKey)
  const lastAt = useRef(0)
  if (found >= 0) lastAt.current = found
  const item = items[found] ?? opened
  const prev = items[lastAt.current - 1]
  const next = items[found >= 0 ? found + 1 : lastAt.current]
  useEffect(() => {
    if (items.length < total && items.length - found <= 6) onLoadMore?.()
  }, [found, items.length, total, onLoadMore])

  const image = item.fileType === 'image'
  const video = item.fileType === 'video'
  const { key, result, error, fail, retry } = usePreview(item, [next, prev])
  const thumb = useLazySrc(mediaThumbs, item, item.fullPath, { eager: true })

  // ---- 画面尺寸
  const stageRef = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = stageRef.current!
    const io = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }))
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const [sharp, setSharp] = useState<{ key: string; w: number; h: number }>()
  const [rough, setRough] = useState<{ key: string; ratio: number }>()
  const natural = sharp?.key === key ? sharp : undefined
  const box = fitBox(item, stage, natural, rough?.key === key ? rough.ratio : 0)

  // ---- 缩放与平移：换文件后自动回到适应窗口
  const [view, setView] = useState<View>()
  const settle = (v: View): View => {
    const scale = Math.min(MAX_SCALE, Math.max(1, v.scale))
    return {
      ...v, scale,
      x: limit(v.x, Math.max(0, (box.w * scale - stage.w) / 2)),
      y: limit(v.y, Math.max(0, (box.h * scale - stage.h) / 2)),
    }
  }
  const settled = (v?: View) => settle(v?.key === key ? v : { key, scale: 1, x: 0, y: 0 })
  const { scale, x, y } = settled(view)
  /** 以画面中的一点为中心缩放，缺省为画面中心 */
  const zoom = (to: (scale: number) => number, atX = 0, atY = 0) => setView((old) => {
    const from = settled(old)
    const target = Math.min(MAX_SCALE, Math.max(1, to(from.scale)))
    const by = target / from.scale
    return settle({ key, scale: target, x: atX - (atX - from.x) * by, y: atY - (atY - from.y) * by })
  })
  const actual = natural && natural.w / window.devicePixelRatio / box.w
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  useEffect(() => {
    if (!image) return
    const el = stageRef.current!
    // React 的 onWheel 是被动监听，无法阻止触控板捏合时的整页缩放
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const { left, top, width, height } = el.getBoundingClientRect()
      zoomRef.current((s) => s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - left - width / 2, e.clientY - top - height / 2)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [image])
  const drag = useRef<{ x: number; y: number }>(undefined)
  const [dragging, setDragging] = useState(false)
  const endDrag = () => {
    drag.current = undefined
    setDragging(false)
  }

  // ---- 键盘：焦点可能因按钮禁用落到 body，所以监听整个窗口
  const go = (to?: MediaItem) => to && onChange(to)
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
    // 后台任务可能在上面又弹出了对话框
    const own = stageRef.current?.closest('dialog')
    if ([...document.querySelectorAll('dialog[open]')].some((d) => d !== own)) return
    // 标记已处理，页面级的空格键才不会接着重新打开
    if (e.key === ' ') {
      e.preventDefault()
      if (!e.repeat) onClose()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      go(e.key === 'ArrowLeft' ? prev : next)
    } else if (e.key === 'Enter' && !(e.target as Element).closest?.('button')) {
      e.preventDefault()
      if (!e.repeat) onOpen(item)
    }
  }
  const keyRef = useRef(onKey)
  keyRef.current = onKey
  useEffect(() => {
    const listen = (e: KeyboardEvent) => keyRef.current(e)
    window.addEventListener('keydown', listen)
    // Dialog 打开后焦点会落到第一个按钮，回车就成了按下它
    stageRef.current!.focus({ preventScroll: true })
    return () => {
      window.removeEventListener('keydown', listen)
      returnFocus.current?.focus({ preventScroll: true })
    }
  }, [returnFocus])

  const frames = result?.frameCount ?? 9
  const meta = [fmtResolution(item), fmtDuration(item.duration), fmtSize(item.size), item.actor].filter(Boolean)
  const tags = item.tags.slice(0, TAGS).join('、') + (item.tags.length > TAGS ? ` 等 ${item.tags.length} 个` : '')
  const chip = 'absolute bottom-3 left-1/2 flex max-w-[80%] -translate-x-1/2 items-center gap-2 rounded-full bg-black/65 px-3.5 py-1.5 text-xs text-white'

  return (
    <Dialog label={`快速预览：${item.name}`} onClose={onClose}
      className="pop-in m-auto h-[calc(100vh-32px)] max-h-none w-[min(1680px,calc(100vw-32px))] max-w-none overflow-hidden rounded-2xl">
      {/* 鼠标点按钮不留焦点，回车与空格始终对应播放和关闭 */}
      <div className="flex h-full flex-col" onMouseDown={(e) => (e.target as Element).closest('button') && e.preventDefault()}>
        <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line pl-4 pr-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
            {video ? <Grid3x3 size={14} aria-hidden /> : <ImageIcon size={14} aria-hidden />}
            {!video ? '快速预览' : frames === 9 ? '9 宫格关键帧预览' : `关键帧预览 · ${frames} 帧`}
          </span>
          <span className="ml-auto text-2xs text-faint">←/→ 切换 · 空格关闭</span>
          <span className="text-xs tabular-nums text-muted">{fmt(lastAt.current + 1)} / {fmt(total)}</span>
          <Button variant="ghost" icon={X} aria-label="关闭预览" title="关闭（空格或 Esc）" onClick={onClose} />
        </header>

        <div ref={thumb.ref} className="relative min-h-0 flex-1">
          <div ref={stageRef} tabIndex={-1} data-quicklook-stage
            className={cx('absolute inset-0 touch-none overflow-hidden bg-canvas outline-none', scale > 1 && (dragging ? 'cursor-grabbing' : 'cursor-grab'))}
            onPointerDown={(e) => {
              if (e.button || scale <= 1) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { x: e.clientX - x, y: e.clientY - y }
              setDragging(true)
            }}
            onPointerMove={(e) => {
              if (drag.current) setView({ key, scale, x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
            }}
            onPointerUp={endDrag} onPointerCancel={endDrag}>
            {item.fileType === 'other' ? (
              <EmptyState icon={FileQuestion} title="这种文件没有预览" text="可以打开或定位文件查看。" />
            ) : stage.w > 0 && (
              <div key={key} className="absolute left-1/2 top-1/2 overflow-hidden rounded-lg"
                style={{ width: box.w, height: box.h, transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale})` }}>
                {!natural && (thumb.src ? (
                  <img src={thumb.src} alt="" draggable={false} className={cx('absolute inset-0 h-full w-full object-contain', !error && 'blur-[3px]')}
                    onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => w && h && setRough({ key, ratio: w / h })} />
                ) : <div className={cx('absolute inset-0 bg-hover', !error && 'shimmer')} />)}
                {result && (
                  <img src={result.dataUrl} alt={video ? `${item.name} 的关键帧` : item.name} draggable={false} data-quicklook-image
                    className={cx('absolute inset-0 h-full w-full object-contain transition-opacity duration-150', !natural && 'opacity-0')}
                    onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => setSharp({ key, w, h })}
                    onError={() => fail('预览图无法显示')} />
                )}
              </div>
            )}
          </div>
          {error ? (
            <div role="alert" className={chip}>
              <TriangleAlert size={14} className="shrink-0" aria-hidden />
              <span className="line-clamp-2" title={error}>高清预览读取失败：{error}</span>
              <button type="button" onClick={retry} className="shrink-0 font-medium underline underline-offset-2">重试</button>
            </div>
          ) : !result && item.fileType !== 'other' && (
            <div role="status" className={chip}>
              <LoaderCircle size={14} className="animate-spin" aria-hidden />{video ? '正在抽取关键帧…' : '正在载入高清图…'}
            </div>
          )}
          <NavButton side="left" label="上一个" disabled={!prev} onClick={() => go(prev)} />
          <NavButton side="right" label="下一个" disabled={!next} onClick={() => go(next)} />
        </div>

        <footer className="flex shrink-0 items-center gap-4 border-t border-line px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <p title={item.fullPath} className="selectable truncate text-sm font-medium">{item.name}</p>
            <p title={item.tags.join('、')} className="mt-0.5 truncate text-xs tabular-nums text-muted">
              {meta.join(' · ')}{tags && <span className="text-faint">{meta.length > 0 && ' · '}{tags}</span>}
            </p>
          </div>
          {image && (
            <div role="group" aria-label="缩放" className="flex shrink-0 items-center gap-0.5">
              <Button variant="ghost" icon={ZoomOut} aria-label="缩小" title="缩小" disabled={scale <= 1} onClick={() => zoom((s) => s / STEP)} />
              <span title="相对适应窗口的大小" className="w-11 text-center text-xs tabular-nums text-muted">{Math.round(scale * 100)}%</span>
              <Button variant="ghost" icon={ZoomIn} aria-label="放大" title="放大" disabled={scale >= MAX_SCALE} onClick={() => zoom((s) => s * STEP)} />
              <Button variant="ghost" icon={Maximize} onClick={() => zoom(() => 1)} className="!px-2 text-xs">适应窗口</Button>
              <Button variant="ghost" title="预览图按实际像素显示" disabled={!actual} onClick={() => actual && zoom(() => actual)} className="!px-2 text-xs">1:1</Button>
            </div>
          )}
          <div className="flex shrink-0 gap-2">
            <Button icon={FolderOpen} onClick={() => onReveal(item)}>定位文件</Button>
            <Button variant="primary" icon={video ? Play : ExternalLink} onClick={() => onOpen(item)}>{video ? '播放' : '打开'} (Enter)</Button>
          </div>
        </footer>
      </div>
    </Dialog>
  )
}

/** 适应窗口时的画面大小；小图不放大，避免一打开就是糊的。 */
function fitBox(item: MediaItem, stage: { w: number; h: number }, natural: { w: number; h: number } | undefined, rough: number) {
  const indexed = item.width && item.height ? item.width / item.height : 0
  // 索引里的宽高可能是旋转前的，方向以缩略图为准
  const guess = indexed && rough && indexed > 1 !== rough > 1 ? 1 / indexed : indexed || rough || 1.5
  const ratio = natural ? natural.w / natural.h : guess
  const longest = Math.max(item.width ?? 0, item.height ?? 0, natural?.w ?? 0, natural?.h ?? 0) / window.devicePixelRatio
  const cap = item.fileType === 'image' && longest ? longest * Math.min(1, ratio) : Infinity
  const w = Math.max(1, Math.min(stage.w - GAP, (stage.h - GAP) * ratio, cap))
  return { w, h: w / ratio }
}

function NavButton({ side, label, disabled, onClick }: { side: 'left' | 'right'; label: string; disabled: boolean; onClick(): void }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight
  return (
    <button type="button" aria-label={label} title={`${label}（${side === 'left' ? '←' : '→'}）`} disabled={disabled} onClick={onClick}
      className={cx('absolute top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white opacity-75 transition hover:bg-black/70 hover:opacity-100 disabled:opacity-20',
        side === 'left' ? 'left-3' : 'right-3')}>
      <Icon size={24} aria-hidden />
    </button>
  )
}
