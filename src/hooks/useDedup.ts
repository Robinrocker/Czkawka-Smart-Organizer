import { useCallback, useRef, useState } from 'react'
import { useToast } from '../components/Toast'
import {
  bulkSelect, FILTERS, isWholeDisk, mergeAnalyzed, needsRelease, normalize, tickBlock, totals, withKeep,
  type BulkKind, type DedupFilter, type TickBlock,
} from '../lib/dedup'
import { api } from '../lib/ipc'
import { errorText, fmt } from '../lib/utils'
import type { DedupFileType, DedupGroup, QuarantineBatch, RestoreResult } from '../types'
import { outcomeToast, type AiTaskState } from './useAiTask'
import { useQuarantineBatches } from './useQuarantineBatches'

interface Scan {
  roots: string[]
  fileType: DedupFileType
  outDir: string
  groups: DedupGroup[]
}

const BLOCK_HINT: Record<TickBlock, string> = {
  没有同扩展名副本: '这一组没有与保留原件同扩展名的副本，不需要隔离',
  涉及外接或未知磁盘: '这一组涉及外接或类型不明的磁盘，请先打开「允许外接 USB 盘参与批选」再勾选',
  保留原件在外接盘: '保留原件在外接盘上，拔盘后快捷方式会失效。请先把内置盘上的副本设为保留',
}

const matcher = (filter: DedupFilter) => FILTERS.find((f) => f.value === filter)!.match

/** 查重工作台的数据与操作；界面只负责展示。onMoved 在磁盘上的文件被移动后调用。 */
export function useDedup(ai: AiTaskState, onMoved: () => void) {
  const notify = useToast()
  const [scan, setScan] = useState<Scan>()
  const [activeId, setActiveId] = useState<number>()
  const [filter, setFilterValue] = useState<DedupFilter>('all')
  // 安全护栏：每次启动都从关闭开始，不记忆
  const [allowUsb, setAllowUsbValue] = useState(false)
  const [stale, setStale] = useState('')
  const [restoring, setRestoring] = useState('')
  const [restored, setRestored] = useState<Record<string, RestoreResult>>({})
  const { batches, error: batchError, reload: reloadBatches } = useQuarantineBatches()

  const groups = scan?.groups ?? []
  /** 后台正在读取或移动这些文件，期间不能改动分组 */
  const locked = !!restoring || !!ai.running?.kind.startsWith('dedup_')
  const busy = !!restoring || !!ai.running
  // 当前组即使不再符合筛选也先留在列表里，否则改选保留项后光标会跳到别的组上
  const view = groups.filter((g) => matcher(filter)(g) || g.id === activeId)
  const active = view.find((g) => g.id === activeId) ?? view[0]
  const chosen = groups.filter((g) => g.selected)

  const latest = useRef({ groups, allowUsb, locked })
  latest.current = { groups, allowUsb, locked }
  const setGroups = useCallback((next: DedupGroup[]) => setScan((s) => s && { ...s, groups: next }), [])
  const replace = useCallback((next: DedupGroup) => {
    setActiveId(next.id)
    setGroups(latest.current.groups.map((g) => (g.id === next.id ? next : g)))
  }, [setGroups])

  // ---- 勾选与改选
  const toggle = useCallback((id: number) => {
    const { groups: list, allowUsb: usb, locked: lock } = latest.current
    const group = list.find((g) => g.id === id)
    if (!group || lock) return
    const block = group.selected ? '' : tickBlock(group, usb)
    if (block) {
      setActiveId(id)
      return notify('info', BLOCK_HINT[block])
    }
    replace({ ...group, selected: !group.selected })
  }, [notify, replace])

  const keep = useCallback((id: number, index: number) => {
    const { groups: list, locked: lock } = latest.current
    const group = list.find((g) => g.id === id)
    if (!group?.files[index] || lock) return
    if (group.keepIndex === index && group.aiStatus === '人工') return
    replace(withKeep(group, index, group.keepIndex === index && group.selected))
    if (group.selected && group.keepIndex !== index) notify('info', '已改选保留原件，本组取消勾选；确认后按空格重新勾选')
  }, [notify, replace])

  /** 看图对比后的决定：保留一张即勾选本组，都保留则取消勾选。 */
  const decide = (id: number, index: number | null) => {
    const group = groups.find((g) => g.id === id)
    if (!group || locked) return
    if (index === null) return replace({ ...group, selected: false })
    const next = withKeep(group, index)
    const block = tickBlock(next, allowUsb)
    replace({ ...next, selected: !block })
    notify(block ? 'info' : 'ok', block ? `已改选保留原件，但暂未勾选：${BLOCK_HINT[block]}` : '已设为保留原件并勾选本组，点「执行安全隔离」后才会移动')
  }

  const bulk = (kind: BulkKind) => {
    if (locked || !scan) return
    if (isWholeDisk(scan.roots)) return notify('info', '扫描范围包含整个磁盘，请逐组核对勾选，或改选资料文件夹后重新扫描')
    const { groups: next, added, skipped } = bulkSelect(groups, kind, allowUsb)
    setGroups(next)
    const total = [...skipped.values()].reduce((a, b) => a + b, 0)
    const why = [...skipped].map(([reason, n]) => `${reason} ${fmt(n)}`).join('、')
    notify(added ? 'ok' : 'info', `${added ? `新增勾选 ${fmt(added)} 组` : '没有可新增勾选的组'}${total ? `；保护跳过 ${fmt(total)} 组（${why}）` : ''}`)
  }
  const clear = () => !locked && setGroups(groups.map((g) => (g.selected ? { ...g, selected: false } : g)))

  const setAllowUsb = (value: boolean) => {
    if (locked) return
    setAllowUsbValue(value)
    if (value) return
    const drop = groups.filter((g) => g.selected && needsRelease(g)).length
    if (!drop) return
    setGroups(groups.map((g) => (g.selected && needsRelease(g) ? { ...g, selected: false } : g)))
    notify('info', `已取消 ${fmt(drop)} 个涉及外接或未知磁盘的组`)
  }

  const setFilter = (value: DedupFilter) => {
    setFilterValue(value)
    const match = matcher(value)
    if (!active || !match(active)) setActiveId(groups.find(match)?.id)
  }

  const move = (step: number) => {
    if (!active) return
    const at = view.indexOf(active)
    setActiveId(view[Math.min(view.length - 1, Math.max(0, at + step))].id)
  }

  // ---- 后台任务
  const run = async (roots: string[], fileType: DedupFileType) => {
    if (busy || !roots.length) return
    const result = await ai.track('dedup_scan', () => api.dedupScan({ roots, fileType }),
      (error) => ({ ok: false, outDir: '', summary: '', groups: [], error }))
    if (result.cancelled) return notify('info', '已取消扫描，没有移动任何文件')
    notify(...outcomeToast(result))
    if (!result.ok) return
    const next = result.groups.map((g) => normalize(g, latest.current.allowUsb))
    setScan({ roots, fileType, outDir: result.outDir, groups: next })
    setFilterValue('all')
    setActiveId(next[0]?.id)
    setStale('')
  }

  const analyze = async (includeVisual: boolean) => {
    if (busy || !groups.length) return
    const result = await ai.track('dedup_ai', () => api.dedupAnalyze({ groups, includeVisual }),
      (error) => ({ ok: false, groups: [], summary: '', error }))
    // 取消或出错时仍可能带回已完成的部分
    if (result.groups.length) setGroups(mergeAnalyzed(latest.current.groups, result.groups, latest.current.allowUsb))
    if (result.cancelled) return notify('info', result.groups.length ? '已取消，完成的推荐已保留' : '已取消 AI 分析，留存建议没有变动')
    notify(...outcomeToast(result))
  }

  const quarantine = async () => {
    if (busy || !scan || !chosen.length) return
    const expected = totals(chosen).copies
    const result = await ai.track('dedup_quarantine',
      () => api.dedupQuarantine({ groups: chosen, roots: scan.roots, outDir: scan.outDir || null, allowUsb }),
      (error) => ({ ok: false, moved: 0, skipped: 0, failed: 0, outDir: '', summary: '', error }))
    const { ok, moved, skipped, failed } = result
    const clean = ok && !skipped && !failed && moved >= expected
    const done = new Set(chosen.map((g) => g.id))
    if (clean) {
      setGroups(latest.current.groups.filter((g) => !done.has(g.id)))
      notify('ok', `已隔离 ${fmt(moved)} 份副本，可随时在「历史批次与一键恢复」中撤销`)
    } else {
      // 只有总数，无法对应到具体组：留在列表里并取消勾选，提示重新扫描
      setGroups(latest.current.groups.map((g) => (done.has(g.id) ? { ...g, selected: false } : g)))
      const detail = moved + skipped + failed ? `（移入 ${fmt(moved)}、跳过 ${fmt(skipped)}、失败 ${fmt(failed)}）` : ''
      setStale(`上次隔离没有全部完成${detail}，列表可能与磁盘不一致。`)
      notify(ok && !failed ? 'info' : 'error', result.error || result.summary || '隔离没有全部完成')
    }
    // 中途出错时也可能已经移走了一部分
    if (moved || !ok) onMoved()
    await reloadBatches()
  }

  const restore = async ({ dirPath }: QuarantineBatch) => {
    if (locked) return
    setRestoring(dirPath)
    let result: RestoreResult
    try {
      result = await api.restoreBatch({ dirPath })
    } catch (err) {
      result = { ok: false, restored: 0, skipped: 0, failed: 0, summary: '', error: errorText(err) }
    }
    setRestored((old) => ({ ...old, [dirPath]: result }))
    notify(result.ok && !result.failed ? 'ok' : 'error',
      result.ok ? `恢复完成：成功 ${fmt(result.restored)}、跳过 ${fmt(result.skipped)}、失败 ${fmt(result.failed)}` : `恢复失败：${result.error || result.summary}`)
    if (result.restored && scan) setStale(`已恢复 ${fmt(result.restored)} 份文件，重新扫描后才会出现在列表里。`)
    if (result.restored || !result.ok) onMoved()
    await reloadBatches()
    setRestoring('')
  }

  return {
    scan, groups, view, active, chosen, filter, allowUsb, stale, busy, locked,
    batches, batchError, reloadBatches, restoring, restored,
    setActiveId, setFilter, setAllowUsb, move, toggle, keep, decide, bulk, clear, run, analyze, quarantine, restore,
    dismissStale: () => setStale(''),
  }
}

export type Dedup = ReturnType<typeof useDedup>
