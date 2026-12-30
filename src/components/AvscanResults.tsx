import { ImageOff, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { AvscanSearchState } from '../hooks/useAvscanSearch'
import { normalizeCode } from '../lib/rename'
import { cx, fmtMoment } from '../lib/utils'
import type { AvscanMatchItem } from '../types'

interface AvscanResultsProps {
  search: AvscanSearchState
  /** 当前显示的画面时刻，用来提示结果来自之前的画面 */
  at?: number
  /** 番号输入框里的内容 */
  code: string
  disabled: boolean
  onPick(code: string): void
  /** 填入番号，同时放到文件名开头 */
  onPickPrefix(code: string): void
}

/** 相似度为 0–100；纯色空白图也有七成左右，低于 80 只作参考 */
const toneOf = (similarity: number) =>
  similarity >= 88 ? 'bg-ok/[0.14] text-ok' : similarity >= 80 ? 'bg-src-plot/[0.16] text-src-plot' : 'bg-hover text-muted'

/** AVScan 候选条：横向滚动，不挤占画面；点卡片填入番号。 */
export function AvscanResults({ search, at, code, disabled, onPick, onPickPrefix }: AvscanResultsProps) {
  const { found, loading, error } = search
  const [picked, setPicked] = useState<AvscanMatchItem>()
  if (!found && !loading && !error) return null
  const moment = found?.at === undefined ? '' : fmtMoment(found.at)
  const chosen = found?.results.find((row) => row === picked && normalizeCode(row.videoCode) === code)
  const status = () => {
    if (loading) return <span className="inline-flex items-center gap-1.5"><RefreshCw size={12} className="animate-spin" aria-hidden />正在 AVScan 比对画面，最长约 25 秒；可以继续改名…</span>
    if (error) return <span className="selectable text-src-plot">AVScan 搜番没有成功：{error}。不影响手动改名，可稍后再试。</span>
    if (!found?.results.length) return `${moment && `${moment} 的画面`}没有找到匹配的番号，换个${moment ? '人物或场景更清楚的画面' : '图片'}再试。`
    if (chosen) return <>已填入番号 <b className="font-semibold text-fg">{code}</b>，点「填入文件名开头」即可写进文件名。</>
    return `${found.at !== undefined && found.at !== at ? `基于上一次搜索的画面（${moment}），切换画面后可重新搜索。` : ''}点候选填入番号，请对照画面核实。`
  }
  return (
    <section aria-label="AVScan 候选" className="mt-2 shrink-0">
      <p role="status" className="line-clamp-2 break-words text-xs text-muted">{status()}</p>
      {!!found?.results.length && (
        <ul className={cx('-mx-0.5 mt-1 flex gap-2 overflow-x-auto p-0.5 transition-opacity', loading && 'opacity-50')}>
          {found.results.map((row, i) => (
            <Match key={`${i}-${row.videoCode}`} row={row} chosen={row === chosen} disabled={disabled}
              onPick={() => {
                setPicked(row)
                onPick(row.videoCode)
              }}
              onPickPrefix={() => {
                setPicked(row)
                onPickPrefix(row.videoCode)
              }} />
          ))}
        </ul>
      )}
    </section>
  )
}

function Match({ row, chosen, disabled, onPick, onPickPrefix }: {
  row: AvscanMatchItem
  chosen: boolean
  disabled: boolean
  onPick(): void
  onPickPrefix(): void
}) {
  const { videoCode, timestamp, thumbDataUrl } = row
  // 先取一位小数再分档，显示的数字与颜色才对得上
  const similarity = Math.round(row.similarity * 10) / 10
  const [broken, setBroken] = useState(false)
  const percent = `${similarity.toFixed(1)}%`
  const low = similarity < 80
  return (
    <li className={cx('relative w-[214px] shrink-0 rounded-lg border transition', chosen ? 'border-accent bg-accent/[0.1]' : 'border-line bg-canvas/60 hover:border-accent/60')}>
      <button type="button" disabled={disabled} aria-pressed={chosen} onClick={onPick}
        aria-label={`采用番号 ${videoCode}，相似度 ${percent}${low ? '，低置信' : ''}${timestamp && `，命中 ${timestamp}`}`}
        title={low ? '相似度偏低，很可能不是同一部作品' : `填入番号 ${videoCode}`}
        className="flex w-full gap-2 rounded-lg p-1.5 text-left disabled:opacity-45">
        {thumbDataUrl && !broken ? (
          <img src={thumbDataUrl} alt="" draggable={false} onError={() => setBroken(true)} className="h-[54px] w-20 shrink-0 rounded-md bg-black object-contain" />
        ) : (
          <span className="flex h-[54px] w-20 shrink-0 items-center justify-center rounded-md bg-hover text-faint"><ImageOff size={18} strokeWidth={1.6} aria-hidden /></span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-xs font-semibold">{videoCode}</span>
          <span className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-2xs tabular-nums">
            <span className={cx('rounded px-1 font-medium', toneOf(similarity))}>{percent}</span>
            {timestamp && <span title="命中画面在原片中的时间点" className="text-faint">{timestamp}</span>}
          </span>
        </span>
      </button>
      {/* 与卡片按钮并列，不能嵌套在里面 */}
      <span className="pointer-events-none absolute bottom-1.5 left-[94px] right-1.5 flex items-center justify-between text-2xs">
        <button type="button" disabled={disabled} onClick={onPickPrefix} title="填入番号，并放到文件名开头"
          className="pointer-events-auto text-accent hover:underline disabled:opacity-45">填入并改名开头</button>
        {low && <span className="text-faint">低置信</span>}
      </span>
    </li>
  )
}
