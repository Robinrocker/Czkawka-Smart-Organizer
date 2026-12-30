import { Blinds, ChevronsLeftRight, Columns2, Pause, Play, Star, ToggleLeft, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { copiesOf, verdictMeta, withKeep } from '../lib/dedup'
import { api } from '../lib/ipc'
import { cx, errorText, fmt } from '../lib/utils'
import type { DedupCompare, DedupFile, DedupGroup } from '../types'
import { Button, Dialog, EmptyState, Segmented, Switch } from './ui'

type Mode = 'side' | 'blink' | 'curtain'
type Box = NonNullable<DedupCompare['box']>

const BLINK_MS = 450
const TONE = { ok: 'bg-ok/[0.14] text-ok', warn: 'bg-src-plot/[0.16] text-src-plot', plain: 'bg-hover text-muted' }

interface CompareModalProps {
  group: DedupGroup
  left: DedupFile
  right: DedupFile
  locked: boolean
  /** 保留 files 中的第几份；null 表示都保留 */
  onDecide(keepIndex: number | null): void
  onClose(): void
}

export function CompareModal({ group, left, right, locked, onDecide, onClose }: CompareModalProps) {
  const [result, setResult] = useState<DedupCompare>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [mode, setMode] = useState<Mode>('side')
  const [marked, setMarked] = useState(true)
  const [zoomed, setZoomed] = useState(false)
  const [ratios, setRatios] = useState([1.5, 1.5])

  useEffect(() => {
    let live = true
    setResult(undefined)
    setError('')
    api.dedupCompare({ pathA: left.path, pathB: right.path }).then(
      (r) => {
        if (!live) return
        if (r.ok && r.previewA && r.previewB) setResult(r)
        else setError(r.error || r.reason || '没有得到可显示的预览图')
      },
      (err) => live && setError(errorText(err)),
    )
    return () => {
      live = false
    }
  }, [left.path, right.path, attempt])

  const box = result?.box ?? null
  const zoom = zoomed && box ? zoomOn(box) : undefined
  const verdict = result && verdictMeta(result.verdict)
  const indexOf = (file: DedupFile) => group.files.findIndex((f) => f.path === file.path)
  const decide = (index: number | null) => {
    onDecide(index)
    onClose()
  }
  const setRatio = (at: number) => (ratio: number) => setRatios((old) => old.map((r, i) => (i === at ? ratio : r)))
  const layerA = result && <Layer src={result.previewA} alt={`左图 ${left.name}`} zoom={zoom} onRatio={setRatio(0)} />
  const layerB = result && <Layer src={result.previewB} alt={`右图 ${right.name}`} zoom={zoom} onRatio={setRatio(1)} />
  const overlay = marked && box && <DiffBox box={box} zoom={zoom} />
  const others = copiesOf(withKeep(group, indexOf(left))).length

  return (
    <Dialog label="图片像素对比" onClose={onClose}
      className="pop-in m-auto h-[calc(100vh-32px)] max-h-none w-[min(1480px,calc(100vw-32px))] max-w-none overflow-hidden rounded-2xl">
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-5 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5">
              <h2 className="shrink-0 text-base font-semibold tabular-nums">第 {group.id} 组 · 像素对比</h2>
              {verdict && <span className={cx('truncate rounded-md px-2 py-0.5 text-xs font-medium', TONE[verdict.tone])}>{verdict.label}</span>}
            </div>
            <p className="selectable mt-0.5 min-h-[17px] truncate text-xs text-muted" title={result?.reason}>{result ? result.reason : error ? '' : '正在逐块比对像素…'}</p>
          </div>
          {result && (
            <dl className="flex shrink-0 gap-5">
              <Metric label="全局差" value={result.globalDiff} />
              <Metric label="最大块差" value={result.maxBlockDiff} />
              <Metric label="边缘差" value={result.edgeDiff} />
            </dl>
          )}
          <Button variant="ghost" icon={X} aria-label="关闭对比" title="关闭（Esc）" onClick={onClose} className="-mr-2" />
        </header>

        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2">
          <Segmented<Mode> label="对比方式" value={mode} onChange={setMode} options={[
            { value: 'side', label: '并排对比', icon: Columns2 },
            { value: 'blink', label: 'A/B 闪切', icon: ToggleLeft },
            { value: 'curtain', label: '卷帘滑块', icon: Blinds },
          ]} />
          <div className="ml-auto flex items-center gap-3">
            {box ? <>
              <Switch label="标出最大差异" checked={marked} onChange={setMarked} />
              <Switch label="放大差异区" checked={zoomed} onChange={setZoomed} />
            </> : result && <span className="text-xs text-muted">没有需要标出的差异区域</span>}
          </div>
        </div>

        <div className="min-h-0 flex-1 px-5 pb-3">
          {error ? (
            <EmptyState icon={TriangleAlert} title="这两张图没能完成对比" text={error}>
              <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>重试</Button>
            </EmptyState>
          ) : !result ? (
            <div className="grid h-full grid-cols-2 gap-4"><div className="shimmer rounded-xl" /><div className="shimmer rounded-xl" /></div>
          ) : mode === 'side' ? (
            <div className="grid h-full grid-cols-2 gap-4">
              <Stage ratio={ratios[0]} tag="A 左图">{layerA}{overlay}</Stage>
              <Stage ratio={ratios[1]} tag="B 右图">{layerB}{overlay}</Stage>
            </div>
          ) : mode === 'blink' ? (
            <Blink ratio={ratios[0]} a={layerA} b={layerB} overlay={overlay} />
          ) : (
            <Curtain ratio={ratios[0]} a={layerA} b={layerB} overlay={overlay} />
          )}
        </div>

        <footer className="shrink-0 border-t border-line px-5 py-3">
          <div className="grid grid-cols-2 gap-4 text-xs">
            <FileLine tag="A" file={left} keep={left.isKeep} />
            <FileLine tag="B" file={right} keep={right.isKeep} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="mr-auto text-xs text-muted">
              {locked ? '后台任务运行中，暂时不能改动分组。' : `选「保留」会勾选本组，其余 ${fmt(others)} 份列为待隔离；执行前还会再次确认。`}
            </p>
            <Button disabled={locked} onClick={() => decide(null)}>都保留（取消本组勾选）</Button>
            <Button variant="primary" disabled={locked} onClick={() => decide(indexOf(left))}>保留左图</Button>
            <Button variant="primary" disabled={locked} onClick={() => decide(indexOf(right))}>保留右图</Button>
          </div>
        </footer>
      </div>
    </Dialog>
  )
}

const Metric = ({ label, value }: { label: string; value: number }) => (
  <div className="text-right">
    <dt className="text-2xs text-faint">{label}</dt>
    <dd className="text-base font-semibold tabular-nums">{value.toFixed(1)}</dd>
  </div>
)

const FileLine = ({ tag, file, keep }: { tag: string; file: DedupFile; keep: boolean }) => (
  <p className="flex min-w-0 items-center gap-2">
    <b className="shrink-0 font-semibold">{tag}</b>
    {keep && <span className="inline-flex shrink-0 items-center gap-1 text-ok"><Star size={11} fill="currentColor" aria-hidden />当前保留</span>}
    <span className="shrink-0 text-muted">{file.drive} {file.bus}</span>
    <span className="selectable min-w-0 truncate font-mono text-muted" title={file.path}>{file.path}</span>
  </p>
)

/** 把差异区移到画面中央并放大；位移按画面尺寸的百分比计算，与实际像素无关。 */
function zoomOn({ x, y, w, h }: Box) {
  const scale = Math.min(6, Math.max(1.6, 0.4 / Math.max(w, h, 0.01)))
  // 不把画面推出边界
  const shift = (center: number) => Math.min(0, Math.max(1 - scale, 0.5 - center * scale)) * 100
  return { scale, transform: `translate(${shift(x + w / 2)}%, ${shift(y + h / 2)}%) scale(${scale})` }
}
type Zoom = ReturnType<typeof zoomOn>
const zoomStyle = (zoom?: Zoom): CSSProperties => ({ transformOrigin: '0 0', transform: zoom?.transform })
const zoomLayer = 'pointer-events-none absolute inset-0 transition-transform duration-200'

/** 按图片比例撑满可用空间的画框，差异框才能与画面对齐。 */
function Stage({ ratio, tag, children }: { ratio: number; tag?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full min-w-0 items-center justify-center [container-type:size]">
      <div className="relative overflow-hidden rounded-xl bg-hover" style={{ aspectRatio: ratio, width: `min(100cqw, ${ratio * 100}cqh)` }}>
        {children}
        {tag && <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 text-xs font-medium text-white">{tag}</span>}
      </div>
    </div>
  )
}

function Layer({ src, alt, zoom, onRatio }: { src: string; alt: string; zoom?: Zoom; onRatio(ratio: number): void }) {
  return (
    <div className={zoomLayer} style={zoomStyle(zoom)}>
      <img src={src} alt={alt} draggable={false} className="h-full w-full object-contain"
        onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => w && h && onRatio(w / h)} />
    </div>
  )
}

function DiffBox({ box, zoom }: { box: Box; zoom?: Zoom }) {
  // 描边不随放大变粗；红框外加白边，深浅画面上都看得清
  const px = (n: number) => `${n / (zoom?.scale ?? 1)}px`
  return (
    <div className={zoomLayer} style={zoomStyle(zoom)}>
      <span className="absolute" style={{
        left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%`,
        borderRadius: px(4), boxShadow: `0 0 0 ${px(3)} #ff3b30, 0 0 0 ${px(4.5)} rgb(255 255 255 / 0.85)`,
      }} />
    </div>
  )
}

interface OverlayProps {
  ratio: number
  a: ReactNode
  b: ReactNode
  overlay: ReactNode
}

function Blink({ ratio, a, b, overlay }: OverlayProps) {
  // 系统要求减少动画时不自动闪烁，由用户手动切换
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [second, setSecond] = useState(false)
  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => setSecond((v) => !v), BLINK_MS)
    return () => clearInterval(timer)
  }, [playing])
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="min-h-0 flex-1">
        <Stage ratio={ratio} tag={second ? 'B 右图' : 'A 左图'}>
          {/* 两层都保持渲染，切换时不会出现空白帧 */}
          <div className="absolute inset-0">{a}</div>
          <div className="absolute inset-0 bg-panel" style={{ opacity: second ? 1 : 0 }}>{b}</div>
          {overlay}
        </Stage>
      </div>
      <div className="flex shrink-0 items-center justify-center gap-2">
        <Button icon={playing ? Pause : Play} onClick={() => setPlaying(!playing)}>{playing ? '停止闪烁' : `自动闪烁（${BLINK_MS} 毫秒）`}</Button>
        <Button onClick={() => {
          setPlaying(false)
          setSecond(!second)
        }} className="w-[100px]">切到 {second ? 'A' : 'B'} 图</Button>
      </div>
    </div>
  )
}

function Curtain({ ratio, a, b, overlay }: OverlayProps) {
  const [at, setAt] = useState(50)
  const box = useRef<HTMLDivElement>(null)
  const clamp = (value: number) => Math.min(100, Math.max(0, value))
  const follow = (clientX: number) => {
    const { left, width } = box.current!.getBoundingClientRect()
    setAt(clamp(((clientX - left) / width) * 100))
  }
  return (
    <Stage ratio={ratio}>
      <div className="absolute inset-0">{a}</div>
      <div className="absolute inset-0 bg-panel" style={{ clipPath: `inset(0 0 0 ${at}%)` }}>{b}</div>
      {overlay}
      <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 text-xs font-medium text-white">A 左图</span>
      <span className="pointer-events-none absolute right-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 text-xs font-medium text-white">B 右图</span>
      <div ref={box} role="slider" tabIndex={0} aria-label="卷帘分割位置，左侧为 A 图，右侧为 B 图" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at)}
        className="absolute inset-0 cursor-ew-resize touch-none focus-visible:outline-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          follow(e.clientX)
        }}
        onPointerMove={(e) => e.buttons & 1 && follow(e.clientX)}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -2, ArrowRight: 2, Home: -100, End: 100 }[e.key]
          if (!step) return
          e.preventDefault()
          setAt(clamp(at + step))
        }}>
        <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.35)]" style={{ left: `${at}%` }}>
          <span className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-[#1b1d22] shadow-[0_2px_10px_rgb(0_0_0/0.4)]">
            <ChevronsLeftRight size={18} aria-hidden />
          </span>
        </span>
      </div>
    </Stage>
  )
}
