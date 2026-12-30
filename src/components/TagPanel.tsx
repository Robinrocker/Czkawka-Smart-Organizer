import { Minus, Plus, X } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import { sourceMeta } from '../lib/sources'
import { cx, fmt } from '../lib/utils'
import type { TagStat } from '../types'
import { PanelSearch } from './SidePanel'
import { Segmented } from './ui'

const PAGE = 200

interface TagPanelProps {
  tags: TagStat[]
  include: string[]
  exclude: string[]
  matchAll: boolean
  onMatchAll(value: boolean): void
  /** 单击：包含 / 取消 */
  onInclude(tag: string): void
  /** 右键或 Alt+单击：排除 / 取消 */
  onExclude(tag: string): void
  onRemove(tag: string): void
  onClear(): void
}

export function TagPanel({ tags, include, exclude, matchAll, onMatchAll, onInclude, onExclude, onRemove, onClear }: TagPanelProps) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const needle = useDeferredValue(filter.trim().toLowerCase())
  const shown = useMemo(() => tags.filter((t) => t.tag.toLowerCase().includes(needle)), [tags, needle])
  const max = tags[0]?.count ?? 1
  const active = [...include.map((tag) => ({ tag, on: true })), ...exclude.map((tag) => ({ tag, on: false }))]

  return (
    <>
      <div className="px-3 pt-2">
        <div className="flex h-5 items-center justify-between">
          <p className="text-2xs text-faint">单击包含，右键排除</p>
          {active.length > 0 && (
            <button type="button" onClick={onClear} className="text-xs text-accent hover:underline">清空筛选</button>
          )}
        </div>
        {active.length > 0 && (
          <div className="mt-2 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
            {active.map(({ tag, on }) => (
              <button key={tag} type="button" title="移除此筛选" onClick={() => onRemove(tag)}
                className={cx('inline-flex h-6 max-w-full items-center gap-1 rounded-full px-2 text-xs',
                  on ? 'bg-accent/[0.16] text-accent' : 'bg-danger/[0.14] text-danger')}>
                {on ? <Plus size={11} strokeWidth={2.6} aria-label="包含" /> : <Minus size={11} strokeWidth={2.6} aria-label="排除" />}
                <span className="truncate">{tag}</span>
                <X size={11} className="shrink-0 opacity-60" aria-hidden />
              </button>
            ))}
          </div>
        )}
        {include.length > 1 && (
          <div className="mt-2">
            <Segmented label="标签匹配方式" value={matchAll ? 'all' : 'any'} onChange={(v) => onMatchAll(v === 'all')}
              options={[{ value: 'all', label: '满足全部' }, { value: 'any', label: '任一即可' }]} />
          </div>
        )}
        <PanelSearch label="查找标签" value={filter} onChange={(value) => {
          setFilter(value)
          setLimit(PAGE)
        }} />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {shown.slice(0, limit).map(({ tag, count, sources }) => {
          const state = include.includes(tag) ? 'in' : exclude.includes(tag) ? 'out' : 'off'
          return (
            <li key={tag}>
              <button
                type="button"
                aria-label={`${tag}，${count} 项，${state === 'in' ? '已包含' : state === 'out' ? '已排除' : '未选'}`}
                title={`来源：${sources.map((s) => sourceMeta(s).label).join('、')}\n单击包含，右键或 Alt+单击排除，再次操作取消`}
                onClick={(e) => (e.altKey ? onExclude : onInclude)(tag)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  onExclude(tag)
                }}
                className={cx(
                  'relative flex h-7 w-full items-center gap-2 overflow-hidden rounded-md px-2 text-left text-sm transition-colors',
                  state === 'in' && 'bg-accent/[0.16] text-accent',
                  state === 'out' && 'bg-danger/[0.13] text-danger',
                  state === 'off' && 'hover:bg-hover',
                )}
              >
                {state === 'off' && (
                  <span aria-hidden className="absolute inset-y-[3px] left-0 rounded bg-hover" style={{ width: `${(count / max) * 100}%` }} />
                )}
                <span className="relative flex w-3 shrink-0 justify-center">
                  {state === 'in' ? <Plus size={12} strokeWidth={2.6} /> : state === 'out' ? <Minus size={12} strokeWidth={2.6} />
                    : <span className={cx('h-1.5 w-1.5 rounded-full', sourceMeta(sources[0] ?? '').dot)} />}
                </span>
                <span className={cx('relative min-w-0 flex-1 truncate', state === 'out' && 'line-through')}>{tag}</span>
                <span className={cx('relative text-2xs tabular-nums', state === 'off' && 'text-faint')}>{fmt(count)}</span>
              </button>
            </li>
          )
        })}
        {shown.length > limit && (
          <li>
            <button type="button" onClick={() => setLimit(limit + PAGE)} className="h-8 w-full rounded-md text-xs text-accent hover:bg-hover">
              再显示 {fmt(Math.min(PAGE, shown.length - limit))} 个
            </button>
          </li>
        )}
        {!shown.length && <li className="px-2 py-6 text-center text-xs text-faint">{tags.length ? '没有匹配的标签' : '还没有标签，先运行向量打标'}</li>}
      </ul>
    </>
  )
}
