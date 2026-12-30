import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '../components/Toast'
import { absorb, duplicateItems, sidesOf, summaryOf, syncPeople, type DuplicateItem } from '../lib/duplicates'
import { api } from '../lib/ipc'
import { errorText, fmt } from '../lib/utils'
import type { FacePerson } from '../types'
import { outcomeToast, type AiTaskState } from './useAiTask'

export interface DuplicateRun {
  items: DuplicateItem[]
  summary: string
  /** 本次结果里已合并的对数 */
  merged: number
}

export interface MergeProgress {
  key: string
  at: number
  total: number
}

type People = ReadonlyMap<number, FacePerson>

/**
 * 查同人任务与最近一次的结果；关闭弹窗后结果、勾选与主名选择仍保留。
 * onMerged 收到「旧编号 → 并入的编号」与最新的全库人物。
 */
export function useDuplicates(ai: AiTaskState, active: boolean, onMerged: (moved: ReadonlyMap<number, number>, people: People) => Promise<void>) {
  const notify = useToast()
  const [run, setRun] = useState<DuplicateRun>()
  const [open, setOpen] = useState(false)
  const [progress, setProgress] = useState<MergeProgress>()
  // 候选来自全库，人物墙可能只显示部分目录，头像另按全库读取
  const [people, setPeople] = useState<People>(new Map())
  const peopleRef = useRef(people)
  // 任务可能跑很久，期间会切换页面，换数据库则会卸载本页
  const latest = useRef({ active, mounted: true })
  latest.current.active = active
  useEffect(() => {
    latest.current.mounted = true
    return () => {
      latest.current.mounted = false
    }
  }, [])

  /** 重新读取人物并更新候选；读取失败时沿用旧资料。 */
  const sync = async (items: DuplicateItem[]) => {
    const before = peopleRef.current
    const list = await api.facePersons(null).catch(() => undefined)
    if (!list) return items
    peopleRef.current = new Map(list.map((p) => [p.personId, p]))
    setPeople(peopleRef.current)
    return syncPeople(items, peopleRef.current, before)
  }

  const find = async (minSim: number, allowWeb: boolean) => {
    const outcome = await ai.run({ kind: 'face_find_duplicates', minSim, allowWeb })
    if (!latest.current.mounted) return
    const pairs = outcome.duplicatePairs ?? []
    if (!pairs.length) {
      if (!outcome.ok) return notify(...outcomeToast(outcome))
      setRun(undefined)
      return notify('info', `没有发现疑似同人。${outcome.summary}`)
    }
    peopleRef.current = new Map()
    setRun({ items: await sync(duplicateItems(pairs)), summary: outcome.summary, merged: 0 })
    setOpen(true)
    if (!latest.current.active) notify('ok', '同人排查已结束，回到「人物人脸」查看结果')
  }

  const show = async () => {
    if (!run) return
    setRun({ ...run, items: await sync(run.items) })
    setOpen(true)
  }

  /** 逐对合并。前面的合并会让后面的编号失效，所以每次都从更新过的候选里取。 */
  const merge = async (keys: string[]) => {
    if (!run || progress || !keys.length) return
    let { items } = run
    const moved = new Map<number, number>()
    let faces = 0
    let failed = 0
    let error = ''
    for (const [i, key] of keys.entries()) {
      const item = items.find((x) => x.key === key)
      if (!item) continue
      setProgress({ key, at: i + 1, total: keys.length })
      const { target, source } = sidesOf(item)
      try {
        faces += (await api.mergePersons(target.personId, [source.personId])).changed
        items = absorb(items, target, [source])
        // 之前并入 source 的，现在都归 target
        for (const [from, to] of moved) if (to === source.personId) moved.set(from, target.personId)
        moved.set(source.personId, target.personId)
      } catch (err) {
        failed++
        error = errorText(err)
        items = items.map((x) => (x.key === key ? { ...x, error } : x))
      }
      setRun({ ...run, items, merged: run.merged + moved.size })
    }
    const linked = run.items.length - items.length - moved.size
    items = await sync(items)
    setRun({ ...run, items, merged: run.merged + moved.size })
    setProgress(undefined)
    if (moved.size) {
      notify('ok', `已合并 ${fmt(moved.size)} 对同人，移入 ${fmt(faces)} 张人脸${linked ? `；另有 ${fmt(linked)} 对随之归为同一人或重复，已移出列表` : ''}`)
    }
    if (failed) notify('error', `${failed > 1 ? `${fmt(failed)} 对` : ''}合并失败：${error}`)
    if (moved.size) await onMerged(moved, peopleRef.current)
  }

  const edit = useCallback((change: (item: DuplicateItem) => DuplicateItem) =>
    setRun((old) => old && { ...old, items: old.items.map(change) }), [])
  /** 在人物墙上合并后，候选里的旧编号随之更新 */
  const absorbed = useCallback((target: FacePerson, sources: FacePerson[]) =>
    setRun((old) => old && { ...old, items: absorb(old.items, summaryOf(target), sources.map(summaryOf)) }), [])
  /** 人物被移除后，涉及他的候选不再有效 */
  const removed = useCallback((personId: number) => setRun((old) => {
    const items = old?.items.filter(({ pair }) => pair.personA.personId !== personId && pair.personB.personId !== personId)
    return old && items?.length ? { ...old, items } : undefined
  }), [])
  const close = useCallback(() => setOpen(false), [])
  /** 清空人脸库后重扫会重新编号，旧结果可能指向别人，必须丢弃 */
  const reset = useCallback(() => setRun(undefined), [])
  return { run, people, progress, visible: open && active, find, show, merge, edit, absorbed, removed, close, reset }
}
