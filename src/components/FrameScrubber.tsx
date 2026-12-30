import { ScanFace } from 'lucide-react'
import { CLEAR_QUALITY } from '../lib/faces'
import { cx, fmtDuration, fmtMoment } from '../lib/utils'
import type { ManualFaceCandidate } from '../types'
import { Button } from './ui'

const JUMPS = [10, 30, 50, 70, 90]

interface FrameScrubberProps {
  /** 秒；读不到时长时为 0 */
  duration: number
  /** 滑块所在时刻，秒 */
  at: number
  burst: boolean
  /** 正在抽帧或保存，仍可拖动滑块选下一处 */
  locked: boolean
  extracting: boolean
  /** 已抽到的人脸，在进度条上标出位置 */
  candidates: ManualFaceCandidate[]
  onAt(seconds: number): void
  onBurst(burst: boolean): void
  onExtract(seconds: number): void
}

/** 视频进度条：拖到人物出现的位置，抽取该处的人脸。 */
export function FrameScrubber({ duration, at, burst, locked, extracting, candidates, onAt, onBurst, onExtract }: FrameScrubberProps) {
  const ready = duration > 0
  // 短视频需要更细的步进
  const step = duration < 120 ? 0.1 : 1
  return (
    <div role="group" aria-label="按进度条抽帧" className="rounded-xl bg-hover px-3 pb-2.5 pt-2">
      <div className="flex items-center gap-3">
        <output aria-label="当前位置" className={cx('min-w-[52px] text-lg font-semibold tabular-nums', ready ? 'text-accent' : 'text-faint')}>{ready ? fmtMoment(at) : '--:--'}</output>
        <span className="text-2xs tabular-nums text-faint">00:00</span>
        <div className="relative min-w-0 flex-1">
          <input type="range" min={0} max={duration || 1} step={step} value={ready ? at : 0} disabled={!ready} aria-label="视频位置" aria-valuetext={fmtMoment(at)}
            onChange={(e) => onAt(Number(e.target.value))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || locked) return
              e.preventDefault()
              onExtract(at)
            }}
            className="block h-5 w-full disabled:opacity-40" />
          {/* 滑块圆点有宽度，两端各留出半个圆点，标记才对得准 */}
          <div aria-hidden className="pointer-events-none absolute inset-x-2 top-full h-1">
            {ready && candidates.map((c) => (
              <span key={c.id} style={{ left: `${Math.min(100, (c.frameSec / duration) * 100)}%` }}
                className={cx('absolute h-1 w-1 -translate-x-1/2 rounded-full', c.quality >= CLEAR_QUALITY ? 'bg-ok' : 'bg-faint/50')} />
            ))}
          </div>
        </div>
        <span className="text-2xs tabular-nums text-faint">{ready ? fmtDuration(duration) : '--:--'}</span>
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        {JUMPS.map((percent) => (
          <button key={percent} type="button" disabled={locked || !ready} title={ready ? `跳到 ${fmtMoment((duration * percent) / 100)} 并抽取` : undefined}
            onClick={() => {
              const seconds = Math.round((duration * percent) / 10) / 10
              onAt(seconds)
              onExtract(seconds)
            }}
            className="h-7 rounded-full border border-line bg-panel/80 px-2.5 text-xs tabular-nums transition hover:border-accent hover:text-accent disabled:pointer-events-none disabled:opacity-45">{percent}%</button>
        ))}
        {!ready && <span className="ml-1 truncate text-xs text-faint">{extracting ? '正在读取视频时长…' : '读不到视频时长，无法按位置抽帧'}</span>}
        <label title="在这一刻前后 0.8 秒内连拍多帧，只留人脸最清晰的一帧" className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
          <input type="checkbox" checked={burst} onChange={(e) => onBurst(e.target.checked)} className="accent-accent" />附近连拍挑最清晰帧
        </label>
        <Button variant="primary" icon={ScanFace} disabled={locked || !ready} onClick={() => onExtract(at)} className="ml-2" title="把这一处的人脸追加到下方，已有的保留（滑块上按回车同样有效）">抽取此处人脸</Button>
      </div>
    </div>
  )
}
