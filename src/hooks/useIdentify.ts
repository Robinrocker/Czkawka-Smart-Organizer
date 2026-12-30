import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '../components/Toast'
import { choiceKey, identityFor, isLockedRefusal, LockedError, lockedChanges, type IdentityChoice } from '../lib/identify'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { AiTask, IdentifyItem } from '../types'
import { outcomeToast, type AiTaskState } from './useAiTask'

export interface IdentifyRun {
  items: IdentifyItem[]
  summary: string
  /** 部分失败的原因，如本地模型没有启动 */
  error: string
  /** 已写入的选择 → 补充说明（可为空串），键见 choiceKey */
  applied: Record<string, string>
}

/** 反查任务与最近一次的结果；关闭弹窗后结果仍保留，换数据库才清空。 */
export function useIdentify(ai: AiTaskState, dbPath: string, active: boolean, onApplied: () => void) {
  const notify = useToast()
  const [result, setResult] = useState<IdentifyRun>()
  const [open, setOpen] = useState(false)
  const written = useRef(new Map<string, string>())
  // 任务可能跑很久，期间会切换页面或数据库
  const latest = useRef({ active, dbPath })
  latest.current = { active, dbPath }

  useEffect(() => {
    setResult(undefined)
    setOpen(false)
    written.current.clear()
  }, [dbPath])

  const run = async (task: AiTask) => {
    const outcome = await ai.run(task)
    if (latest.current.dbPath !== dbPath) return notify('info', '数据库已切换，上一个库的反查结果没有保留')
    const items = outcome.identifyItems ?? []
    if (!items.length) return notify(...outcomeToast(outcome))
    written.current.clear()
    setResult({ items, summary: outcome.summary, error: outcome.ok || outcome.cancelled ? '' : outcome.error ?? '', applied: {} })
    setOpen(true)
    if (!latest.current.active) notify('ok', '反查已结束，回到「媒体与剧情库」查看结果')
  }

  /** 写入一项选择；失败时抛出，由弹窗就地提示。遇到人工锁定时抛出 LockedError，确认后带 force 重试。 */
  const apply = async (item: IdentifyItem, choice: IdentityChoice, force = false) => {
    const { contentKey, path } = item
    // 先读最新资料，才能判断哪些内容不该覆盖
    const { items } = await api.search({
      roots: null, includeTags: [], excludeTags: [], matchAllTags: true, query: path, fileType: 'all', limit: 50, offset: 0,
    })
    const current = items.find((i) => i.contentKey === contentKey)
    const { identity, note } = identityFor(item, choice, current, written.current.get(contentKey))
    const { changed } = await api.applyIdentity({ ...identity, ...(force && { forceOverwriteLocked: true }) }).catch((err) => {
      throw isLockedRefusal(errorText(err)) ? new LockedError(lockedChanges(identity, current)) : err
    })
    if (!changed) throw new Error('没有可写入的内容')
    if (identity.plotSummary) written.current.set(contentKey, identity.plotSummary)
    setResult((old) => {
      if (!old?.items.includes(item)) return old
      // 采纳候选会取代这个文件之前的选择；画面描述是独立字段，仍然有效
      const kept = Object.entries(old.applied).filter(([key]) =>
        typeof choice !== 'number' || !key.startsWith(`${contentKey}|`) || key === choiceKey(item, 'visual'))
      return { ...old, applied: { ...Object.fromEntries(kept), [choiceKey(item, choice)]: note } }
    })
    onApplied()
  }

  /** 文件改名后，保留的反查结果跟着换成新路径，打开与写入才找得到它 */
  const moved = (contentKey: string, path: string, name: string) => setResult((old) => old && {
    ...old, items: old.items.map((i) => (i.contentKey === contentKey ? { ...i, path, name } : i)),
  })

  const show = useCallback(() => setOpen(true), [])
  const close = useCallback(() => setOpen(false), [])
  return { result, visible: open && active && !!result, run, apply, moved, show, close }
}
