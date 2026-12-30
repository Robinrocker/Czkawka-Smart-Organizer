import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '../components/Toast'
import { canSelect } from '../lib/intake'
import { api } from '../lib/ipc'
import { errorText, fmt } from '../lib/utils'
import type { IntakeChatRequest, IntakeChatResult, IntakeExecResult, IntakePlanRequest, IntakeReassign, IntakeState } from '../types'
import type { AiTaskState } from './useAiTask'

/** 每次保存都要启动一次侧车进程，连续勾选合并成一次 */
const SAVE_DELAY = 400

/** 入库工作台的数据与操作；计划以后端会话为准，勾选先在本地生效再合并保存。 */
export function useIntake(ai: AiTaskState) {
  const notify = useToast()
  const { quiet } = ai
  const [state, setState] = useState<IntakeState>()
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  /** 已发出、还没有得到回复的消息 */
  const [asking, setAsking] = useState('')
  const [webBlocked, setWebBlocked] = useState<NonNullable<IntakeChatResult['webBlocked']>>([])

  const current = useRef<IntakeState>(undefined)
  const held = useRef(false)
  /** 后端尚未确认的勾选 */
  const draft = useRef(new Map<number, boolean>())
  const chain = useRef(Promise.resolve(true))
  const timer = useRef<number>(undefined)
  // 侧车同一时间只跑一个任务，读取会话与保存勾选也算在内
  const occupied = useRef(false)
  occupied.current = !!ai.running

  const show = useCallback((next: IntakeState) => {
    current.current = next
    setState(next)
  }, [])

  /** 采用后端返回的会话，同时保留还没保存的勾选。 */
  const accept = useCallback((next: IntakeState) => {
    const pending = draft.current
    show(pending.size
      ? { ...next, plans: next.plans.map((p) => ({ ...p, selected: pending.get(p.id) ?? p.selected })) }
      : next)
  }, [show])

  const fetchState = useCallback(async () => {
    try {
      accept(await quiet(api.intakeState))
      setLoadError('')
    } catch (err) {
      setLoadError(errorText(err))
    }
  }, [accept, quiet])

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    chain.current = chain.current.then(async () => {
      const batch = new Map(draft.current)
      if (!batch.size) return true
      try {
        const next = await quiet(() => api.updateIntakePlans({ toggleIds: [...batch].map(([id, selected]) => ({ id, selected })) }))
        for (const [id, selected] of batch) if (draft.current.get(id) === selected) draft.current.delete(id)
        accept(next)
        return true
      } catch (err) {
        draft.current.clear()
        await fetchState()
        notify('error', `保存勾选失败，已恢复到上次保存的状态：${errorText(err)}`)
        return false
      }
    })
    return chain.current
  }, [accept, fetchState, notify, quiet])

  // 首次打开时读取会话；别的任务占着侧车时，等它结束再读取或补存勾选
  const running = !!ai.running
  useEffect(() => {
    if (running) return
    if (!current.current) void fetchState()
    else if (draft.current.size && !held.current) void flush()
  }, [running, fetchState, flush])

  /** 独占会话执行一项操作：先存好勾选，期间不接受其他改动。 */
  const exclusive = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (held.current || occupied.current) return undefined
    held.current = true
    setSaving(true)
    try {
      return (await flush()) ? await work() : undefined
    } finally {
      held.current = false
      setSaving(false)
    }
  }

  /** 不显示进度条的小改动。 */
  const mutate = (what: string, call: () => Promise<IntakeState>) => exclusive(async () => {
    try {
      accept(await quiet(call))
      return true
    } catch (err) {
      notify('error', `${what}失败：${errorText(err)}`)
      await fetchState()
      return false
    }
  })

  // ---- 勾选
  const select = useCallback((ids: Iterable<number>, selected: boolean) => {
    const now = current.current
    if (!now || held.current || occupied.current) return 0
    const wanted = new Set(ids)
    const changed = new Set(now.plans.filter((p) => wanted.has(p.id) && p.selected !== selected && (!selected || canSelect(p))).map((p) => p.id))
    if (!changed.size) return 0
    for (const id of changed) draft.current.set(id, selected)
    show({ ...now, plans: now.plans.map((p) => (changed.has(p.id) ? { ...p, selected } : p)) })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (!occupied.current) void flush()
    }, SAVE_DELAY)
    return changed.size
  }, [flush, show])

  // ---- 后台任务
  const plan = (req: IntakePlanRequest) => exclusive(async () => {
    setWebBlocked([])
    const result = await ai.track<{ state?: IntakeState; error: string }>('intake_plan',
      async () => ({ state: await api.runIntakePlan(req), error: '' }), (error) => ({ error }))
    if (result.state) accept(result.state)
    else await fetchState()
    if (result.cancelled) notify('info', '已取消生成方案，没有移动任何文件')
    else if (result.state) notify('ok', result.state.summary || `已生成 ${fmt(result.state.plans.length)} 条入库计划`)
    else notify('error', `生成方案失败：${result.error}`)
    return !!result.state && !result.cancelled
  })

  /** 返回是否得到回复；没有得到时由输入框恢复原文。 */
  const ask = (req: IntakeChatRequest) => exclusive(async () => {
    setAsking(req.message)
    setWebBlocked([])
    const result = await ai.track<Partial<IntakeChatResult>>('intake_chat',
      () => api.runIntakeChat(req), (error) => ({ ok: false, error }))
    if (result.state) accept(result.state)
    else await fetchState()
    setAsking('')
    setWebBlocked(result.webBlocked ?? [])
    if (result.cancelled) notify('info', '已取消这次推演')
    else if (!result.ok) notify('error', `军师没有完成推演：${result.error || result.reply || '未知原因'}`)
    else if (result.appliedRulesCount) notify('ok', `已应用 ${fmt(result.appliedRulesCount)} 条规则`)
    return !!result.ok && !result.cancelled
  })

  /** confirmed 是确认弹窗里列出的条目；与后端实际勾选不一致时不执行。 */
  const execute = (leaveLnk: boolean, confirmed: number[]) => exclusive(async () => {
    const actual = current.current!.plans.filter((p) => p.selected).map((p) => p.id)
    const expected = new Set(confirmed)
    if (actual.length !== expected.size || actual.some((id) => !expected.has(id))) {
      notify('error', '勾选与确认时不一致，没有移动任何文件。请核对后重新执行')
      return undefined
    }
    const result = await ai.track<Partial<IntakeExecResult> & { error?: string }>('intake_exec',
      () => api.executeIntakePlans({ leaveLnk }), (error) => ({ error }))
    if (result.state) accept(result.state)
    else await fetchState()
    if (result.error !== undefined) notify('error', `移入中断：${result.error}。已移入的文件以流水记录为准`)
    return result.error === undefined ? (result as IntakeExecResult & { cancelled: boolean }) : undefined
  })

  // ---- 会话改动
  const reassign = async (req: IntakeReassign) => {
    const ok = await mutate('改派', () => api.updateIntakePlans({ reassign: req }))
    if (ok) notify('ok', `已改派 ${fmt(req.ids.length)} 项，标记为人工指定`)
    return ok
  }
  const removeRule = (id: string) => mutate('删除规则', () => api.updateIntakePlans({ removeRuleId: id }))
  const applyPending = async (overwriteManual: boolean) => {
    if (await mutate('应用方案', () => api.applyIntakePending({ overwriteManual }))) notify('ok', '方案已应用到左侧计划，还没有移动任何文件')
  }
  const reset = async () => {
    const ok = await mutate('重置会话', () => api.resetIntakeSession())
    if (ok) setWebBlocked([])
    return ok
  }

  return {
    state, loadError, asking, webBlocked,
    /** 会话正在被读写，或侧车被其他任务占用，暂不接受改动 */
    busy: saving || running,
    reload: fetchState, select, plan, ask, execute, reassign, removeRule, applyPending, reset,
  }
}

export type Intake = ReturnType<typeof useIntake>
