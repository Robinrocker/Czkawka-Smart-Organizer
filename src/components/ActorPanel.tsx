import { UserRound, X } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import { cx, fmt } from '../lib/utils'
import type { ActorStat } from '../types'
import { PanelSearch } from './SidePanel'

const PAGE = 200

interface ActorPanelProps {
  actors: ActorStat[]
  error: string
  active: string | null
  onPick(actor: string | null): void
}

export function ActorPanel({ actors, error, active, onPick }: ActorPanelProps) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const needle = useDeferredValue(filter.trim().toLowerCase())
  const shown = useMemo(() => actors.filter((a) => a.actor.toLowerCase().includes(needle)), [actors, needle])
  const max = Math.max(1, ...actors.slice(0, 1).map((a) => a.count))

  return (
    <>
      <div className="px-3 pt-1">
        {active !== null && (
          <button type="button" title="移除此筛选" onClick={() => onPick(null)}
            className="mt-2 inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-accent/[0.16] px-2 text-xs text-accent">
            <UserRound size={11} strokeWidth={2.4} className="shrink-0" aria-hidden />
            <span className="truncate">{active}</span>
            <X size={11} className="shrink-0 opacity-60" aria-hidden />
          </button>
        )}
        <PanelSearch label="查找人物" value={filter} onChange={(value) => {
          setFilter(value)
          setLimit(PAGE)
        }} />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {shown.slice(0, limit).map(({ actor, count }) => {
          const on = actor === active
          return (
            <li key={actor}>
              <button type="button" aria-pressed={on} title={`${actor}，${fmt(count)} 部作品`} onClick={() => onPick(on ? null : actor)}
                className={cx('relative flex h-7 w-full items-center gap-2 overflow-hidden rounded-md px-2 text-left text-sm transition-colors',
                  on ? 'bg-accent/[0.16] text-accent' : 'hover:bg-hover')}>
                {!on && <span aria-hidden className="absolute inset-y-[3px] left-0 rounded bg-hover" style={{ width: `${(count / max) * 100}%` }} />}
                <UserRound size={12} className={cx('relative shrink-0', !on && 'text-faint')} aria-hidden />
                <span className="relative min-w-0 flex-1 truncate">{actor}</span>
                <span className={cx('relative text-2xs tabular-nums', !on && 'text-faint')}>{fmt(count)}</span>
              </button>
            </li>
          )
        })}
        {shown.length > limit && (
          <li>
            <button type="button" onClick={() => setLimit(limit + PAGE)} className="h-8 w-full rounded-md text-xs text-accent hover:bg-hover">
              再显示 {fmt(Math.min(PAGE, shown.length - limit))} 位
            </button>
          </li>
        )}
        {!shown.length && (
          <li className="px-2 py-6 text-center text-xs text-faint">
            {error ? `读取人物失败：${error}` : actors.length ? '没有匹配的人物' : '还没有人物资料，先运行「查番号生成剧情」'}
          </li>
        )}
      </ul>
    </>
  )
}
