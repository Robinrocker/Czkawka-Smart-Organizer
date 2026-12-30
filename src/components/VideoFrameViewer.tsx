import { RefreshCw, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import type { VideoFrameState } from '../hooks/useVideoFrame'
import { cx, fmtMoment } from '../lib/utils'
import { Button } from './ui'

const JUMPS = [1, 5, 15, 30, 50, 75, 90]
/** 拖动中停顿这么久就先抽一帧 */
const SETTLE = 300
const pill = 'h-7 rounded-full border border-line bg-panel/80 px-2.5 text-xs tabular-nums transition hover:border-accent hover:text-accent disabled:pointer-events-none disabled:opacity-45'

/** 单帧高清画面与进度条：拖动或点跳点，看清片头番号、水印与人物。 */
export function VideoFrameViewer({ view, disabled, action }: {
  view: VideoFrameState
  disabled: boolean
  /** 对当前画面的操作，放在跳点一行的末尾 */
  action?: ReactNode
}) {
  const { frame, duration, at, loading, error, seek, flush } = view
  const ready = duration > 0
  const locked = disabled || !ready
  // 满一小时的视频，两边都显示小时，数字不会忽长忽短
  const clock = (seconds: number) => (duration >= 3600 && seconds < 3600 ? `00:${fmtMoment(seconds)}` : fmtMoment(seconds))
  return (
    <section aria-label="视频抽帧" className="flex min-h-0 flex-1 flex-col">
      <div aria-busy={loading} className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-black text-white">
        {frame && (
          <img src={frame.dataUrl} alt={`${clock(frame.timestampSec)} 的画面`} draggable={false} onError={() => view.fail('抽到的画面无法显示')}
            className={cx('absolute inset-0 h-full w-full object-contain transition-opacity', loading && 'opacity-50')} />
        )}
        {loading && !frame && <div aria-hidden className="shimmer absolute inset-0 opacity-60" />}
        {loading && (
          <p role="status" className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 whitespace-nowrap rounded-lg bg-black/70 px-3 py-1.5 text-xs">
            <RefreshCw size={13} className="animate-spin" aria-hidden />{frame ? `正在抽取 ${clock(at)} 的画面…` : '正在读取视频并抽取画面…'}
          </p>
        )}
        {error && !loading && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/85 px-8 text-center">
            <TriangleAlert size={24} strokeWidth={1.6} className="text-[#ff8080]" aria-hidden />
            <p className="selectable max-w-lg break-words text-sm">抽帧失败：{error}</p>
            <Button icon={RefreshCw} disabled={disabled} onClick={view.retry} className="mt-1 !border-white/25 !bg-white/10 !text-white hover:!bg-white/20">重试</Button>
          </div>
        )}
      </div>
      <div className="mt-2 flex items-center gap-3">
        <output aria-label="当前位置与总时长" className="shrink-0 text-sm tabular-nums">
          <b className={cx('font-semibold', ready ? 'text-accent' : 'text-faint')}>{ready ? clock(at) : '--:--'}</b>
          <span className="text-faint"> / {ready ? clock(duration) : '--:--'}</span>
        </output>
        {/* 短视频需要更细的步进 */}
        <input type="range" min={0} max={duration || 1} step={duration < 120 ? 0.1 : 1} value={at} disabled={locked}
          aria-label="视频位置" aria-valuetext={clock(at)}
          onChange={(e) => seek(Number(e.target.value), SETTLE)} onPointerUp={flush}
          className="block h-5 min-w-0 flex-1 disabled:opacity-40" />
      </div>
      <div role="group" aria-label="快捷跳点" className="mt-1 flex items-center gap-1.5">
        <button type="button" disabled={locked || at <= 0} title="后退 10 秒" onClick={() => seek(at - 10)} className={pill}>-10s</button>
        <button type="button" disabled={locked || at >= duration} title="前进 10 秒" onClick={() => seek(at + 10)} className={pill}>+10s</button>
        <span aria-hidden className="mx-1 h-4 w-px bg-line" />
        {JUMPS.map((percent) => {
          const to = Math.round((duration * percent) / 10) / 10
          return (
            <button key={percent} type="button" disabled={locked} title={ready ? `跳到 ${clock(to)}` : undefined} onClick={() => seek(to)} className={pill}>{percent}%</button>
          )
        })}
        {/* 说明放在画面外：角落常有水印，不能挡住 */}
        <span className="ml-auto min-w-0 truncate text-2xs tabular-nums text-faint">
          {ready || loading ? `片头常有番号，角落常有水印${frame ? ` · ${frame.width}×${frame.height}` : ''}` : '读不到视频时长，无法按位置抽帧'}
        </span>
        {action}
      </div>
    </section>
  )
}
