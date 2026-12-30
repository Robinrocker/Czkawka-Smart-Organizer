import { ScanFace, SearchX, TriangleAlert, UserRoundSearch } from 'lucide-react'
import { useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEscape } from '../hooks/useEscape'
import { usePref } from '../hooks/usePref'
import { defaultTarget, matchesCup, matchesPerson, sortPersons, type CupFilter, type PersonSortBy } from '../lib/faces'
import { fmt } from '../lib/utils'
import type { FacePerson } from '../types'
import { MergeBar } from './MergeBar'
import { PersonCard } from './PersonCard'
import { PersonFilterBar, type PersonSort } from './PersonFilterBar'
import { Button, EmptyState } from './ui'

interface PersonWallProps {
  persons: FacePerson[]
  loading: boolean
  error: string
  query: string
  /** 设置了目录范围，不是全库 */
  scoped: boolean
  taskRunning: boolean
  /** 当前的扫描选项，如“仅女性人脸” */
  scanNote: string
  onOpen(person: FacePerson): void
  onRename(person: FacePerson): void
  onMerge(target: FacePerson, sources: FacePerson[]): Promise<boolean>
  onScan(): void
  onReload(): void
  onClearQuery(): void
}

/** 合并浮条占用的高度 */
const BAR_SPACE = 88

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(192px,1fr))] gap-2 p-4'

/** 按身高、年份排序时，在卡片上显示排序依据 */
const sortDetail = (person: FacePerson, by: PersonSortBy) =>
  by === 'height' && person.heightCm ? `${person.heightCm}cm` : by === 'birth' && person.birthYear ? `${person.birthYear}年` : undefined

export function PersonWall(p: PersonWallProps) {
  const { persons, onMerge } = p
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [pickedIds, setPickedIds] = useState<ReadonlySet<number>>(new Set())
  const [targetId, setTargetId] = useState<number>()
  const [merging, setMerging] = useState(false)
  const [sort, setSort] = usePref<PersonSort>('personSort', { by: 'works', dir: 'desc' })
  const [minRating, setMinRating] = useState(0)
  const [cup, setCup] = useState<CupFilter>('all')
  const filtering = minRating > 0 || cup !== 'all'

  const needle = useDeferredValue(p.query.trim().toLowerCase())
  const shown = useMemo(() => sortPersons(persons.filter((person) =>
    matchesPerson(person, needle) && person.rating >= minRating && matchesCup(person.cup, cup)), sort.by, sort.dir),
  [persons, needle, minRating, cup, sort])
  // 换了搜索词或筛选条件仍保留已选的人物，方便分几次查找再合并；已不存在的自动剔除
  const picked = useMemo(() => persons.filter((person) => pickedIds.has(person.personId)), [persons, pickedIds])
  const target = picked.find((person) => person.personId === targetId) ?? defaultTarget(picked)
  const named = useMemo(() => persons.filter((person) => person.name).length, [persons])

  // 浮条出现时在顶部留出位置，同时滚动相同距离：卡片不移位，连续勾选才不会点错
  const selecting = picked.length > 0
  useLayoutEffect(() => {
    if (!selecting) return
    const scroller = scrollRef.current!
    scroller.scrollTop += BAR_SPACE
    return () => {
      scroller.scrollTop -= BAR_SPACE
    }
  }, [selecting])

  const clear = useCallback(() => {
    setPickedIds(new Set())
    setTargetId(undefined)
  }, [])
  useEscape(rootRef, clear)
  /** 换了排序或筛选后从头看起 */
  const rearrange = (change: () => void) => {
    change()
    scrollRef.current?.scrollTo({ top: 0 })
  }
  const clearFilters = () => {
    setMinRating(0)
    setCup('all')
    if (needle) p.onClearQuery()
  }
  const toggle = useCallback(({ personId }: FacePerson) => setPickedIds((old) => {
    const next = new Set(old)
    if (!next.delete(personId)) next.add(personId)
    return next
  }), [])
  const merge = async () => {
    if (!target) return
    setMerging(true)
    if (await onMerge(target, picked.filter((person) => person !== target))) clear()
    setMerging(false)
  }

  const placeholder = () => {
    if (p.error && !persons.length) {
      return (
        <EmptyState icon={TriangleAlert} title="读取人物失败" text={p.error}>
          <Button variant="primary" onClick={p.onReload}>重试</Button>
        </EmptyState>
      )
    }
    if (!persons.length && p.loading) {
      return (
        <div aria-label="正在读取人物" className={GRID}>
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="flex flex-col items-center px-3 pb-3 pt-4">
              <div className="shimmer h-40 w-40 rounded-full" />
              <div className="shimmer mt-4 h-3.5 w-20 rounded" />
            </div>
          ))}
        </div>
      )
    }
    if (!persons.length) {
      return (
        <EmptyState icon={UserRoundSearch} title={p.scoped ? '当前目录范围内还没有人物' : '还没有人物'}
          text="扫描图片和视频里的人脸，相似的会自动归成同一个人。全程在本机完成，照片不会上传。">
          <Button variant="primary" icon={ScanFace} disabled={p.taskRunning} title={p.scanNote} onClick={p.onScan}>扫描人脸（图片+视频）</Button>
        </EmptyState>
      )
    }
    if (!shown.length && filtering) {
      return (
        <EmptyState icon={SearchX} title="没有符合条件的人物" text="放宽评分或 Cup 条件再试。还没有评分或档案资料的人物不会出现在筛选结果里。">
          <Button onClick={clearFilters}>清除筛选</Button>
        </EmptyState>
      )
    }
    if (!shown.length) {
      return (
        <EmptyState icon={SearchX} title="没有匹配的人物" text={`没有名字或个人特点包含「${p.query.trim()}」的人物。`}>
          <Button onClick={p.onClearQuery}>清空搜索</Button>
        </EmptyState>
      )
    }
    return null
  }

  return (
    <div ref={rootRef} className="flex h-full flex-col">
      {persons.length > 0 && (
        <PersonFilterBar sort={sort} minRating={minRating} cup={cup} onSort={(next) => rearrange(() => setSort(next))}
          onMinRating={(value) => rearrange(() => setMinRating(value))} onCup={(value) => rearrange(() => setCup(value))} />
      )}
      <div className="relative min-h-0 flex-1">
        {target && (
          <MergeBar picked={picked} target={target} merging={merging} onTarget={setTargetId} onMerge={() => void merge()} onClear={clear} />
        )}
        <div ref={scrollRef} data-scroll-root className="h-full overflow-y-auto [overflow-anchor:none]">
          {placeholder() ?? (
            <div style={selecting ? { paddingTop: BAR_SPACE, minHeight: `calc(100% + ${BAR_SPACE}px)` } : undefined}>
              <div className={GRID}>
                {shown.map((person) => (
                  <PersonCard key={person.personId} person={person} selected={pickedIds.has(person.personId)} selecting={selecting}
                    detail={sortDetail(person, sort.by)} onOpen={p.onOpen} onToggle={toggle} onRename={p.onRename} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <footer className="flex h-8 shrink-0 items-center gap-3 border-t border-line px-4 text-2xs tabular-nums text-faint">
        <span>{needle || filtering ? `找到 ${fmt(shown.length)} / ${fmt(persons.length)} 个人物` : `${fmt(persons.length)} 个人物，已命名 ${fmt(named)} 个`}</span>
        {p.error && persons.length > 0 && <span className="min-w-0 truncate text-danger">刷新失败：{p.error}</span>}
      </footer>
    </div>
  )
}
