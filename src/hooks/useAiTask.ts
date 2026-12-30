import { useCallback, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { AiTask, AiTaskKind, AiTaskResult, FaceSearchResult } from '../types'

export type DedupTaskKind = 'dedup_scan' | 'dedup_ai' | 'dedup_quarantine'
export type IntakeTaskKind = 'intake_plan' | 'intake_chat' | 'intake_exec'
/** 以脸搜图、手动抽帧、查名字、挑选头像、查重与入库不走 run_ai_task，但同样独占 AI 进程，进度事件也相同。 */
export type RunningKind = AiTaskKind | DedupTaskKind | IntakeTaskKind | 'face_search' | 'face_extract' | 'face_commit' | 'face_lookup' | 'avatar_search' | 'avatar_apply'

export const TASK_LABEL: Record<RunningKind, string> = {
  auto_tag: '向量秒打标',
  vlm_tag: 'Chat4B 精打标',
  enrich_plot: '生成剧情与 Tag',
  media_identify: '反查识别',
  subtitle_generate: '获取 / 生成字幕',
  normalize_tags: '规范化清洗标签',
  backfill_release_years: '补全发行年份',
  scan_video_attributes: '扫描字幕与码制状态',
  face_scan: '扫描人脸',
  face_enroll: '演员极速建档',
  face_recluster: '重新聚类',
  face_auto_name: '自动命名',
  face_fetch_avatars: '联网获取高清头像',
  face_fetch_profiles: '联网补全档案',
  face_find_duplicates: '排查疑似同人',
  face_refresh_covers: '重评本地封面',
  face_search: '以脸搜全库',
  face_extract: '手动抽帧提人脸',
  face_commit: '加入人脸样本',
  face_lookup: '联网查名字',
  avatar_search: '联网搜索备选头像',
  avatar_apply: '设置头像',
  dedup_scan: '扫描重复文件',
  dedup_ai: '本地 AI 推荐留存',
  dedup_quarantine: '安全隔离',
  intake_plan: '生成入库方案',
  intake_chat: 'AI 军师推演',
  intake_exec: '安全移入',
}

export interface RunningTask {
  kind: RunningKind
  message: string
  percent: number | null
  cancelling: boolean
}

type TaskOutcome = AiTaskResult & { cancelled: boolean }

export interface AiTaskState {
  running: RunningTask | null
  run(task: AiTask): Promise<TaskOutcome>
  searchByFace(args: Parameters<typeof api.searchByFace>[0]): Promise<FaceSearchResult & { cancelled: boolean }>
  /** 占用唯一的 AI 进程执行 work，期间更新进度；出错时由 failed 转成结果 */
  track<T>(kind: RunningKind, work: () => Promise<T>, failed: (message: string) => T): Promise<T & { cancelled: boolean }>
  /** 不显示进度的短读写：同样要占用侧车，逐个排队，后续任务会等它结束 */
  quiet<T>(work: () => Promise<T>): Promise<T>
  cancel(): Promise<void>
}

/** 任务结束后的提示。 */
export const outcomeToast = (r: TaskOutcome): ['ok' | 'info' | 'error', string] =>
  r.ok ? ['ok', r.summary]
    : r.cancelled ? ['info', r.summary || '任务已取消']
      : ['error', r.error || r.summary || '任务失败']

/** 后端未给百分比时，从“视觉打标 3/20：xxx”这类消息里推算（正在处理第 3 个，即已完成 2 个）。 */
function percentOf(message: string, percent: number | undefined | null): number | null {
  if (typeof percent === 'number') return Math.min(100, Math.max(0, percent))
  // 查重扫描分阶段汇报，如“3/4  复核结果 已复核 1,200 / 3,400 组”：先定位阶段，再加上阶段内的进度
  const stage = /^(\d+)\/(\d+)\s+/.exec(message)
  if (stage && Number(stage[2])) {
    const inner = percentOf(message.slice(stage[0].length), null) ?? 0
    return Math.min(100, ((Number(stage[1]) - 1 + inner / 100) / Number(stage[2])) * 100)
  }
  const m = /(第\s*)?([\d,]+)\s*\/\s*([\d,]+)/.exec(message)
  if (!m) return null
  const [at, total] = [m[2], m[3]].map((text) => Number(text.replace(/,/g, '')))
  if (!total) return null
  return Math.min(100, ((m[1] || message.includes('：') ? at - 1 : at) / total) * 100)
}

export function useAiTask(): AiTaskState {
  const [running, setRunning] = useState<RunningTask | null>(null)
  const busy = useRef(false)
  const cancelled = useRef(false)
  const background = useRef<Promise<unknown>>(Promise.resolve())

  const track = useCallback(async <T,>(kind: RunningKind, work: () => Promise<T>, failed: (message: string) => T) => {
    if (busy.current) return { ...failed('已有任务在运行，请等待完成或先取消。'), cancelled: false }
    busy.current = true
    cancelled.current = false
    setRunning({ kind, message: '正在准备…', percent: null, cancelling: false })
    let stop = () => {}
    try {
      stop = await api.onProgress((p) =>
        setRunning((r) => r && { ...r, message: p.message, percent: percentOf(p.message, p.percent) ?? r.percent }),
      )
      await background.current
      return { ...(await work()), cancelled: cancelled.current }
    } catch (err) {
      return { ...failed(errorText(err)), cancelled: cancelled.current }
    } finally {
      stop()
      busy.current = false
      setRunning(null)
    }
  }, [])

  const quiet = useCallback(<T,>(work: () => Promise<T>) => {
    const job = background.current.then(work)
    background.current = job.catch(() => {})
    return job
  }, [])

  const run = useCallback((task: AiTask) =>
    track<AiTaskResult>(task.kind, () => api.runTask(task), (summary) => ({ ok: false, summary })), [track])
  const searchByFace = useCallback<AiTaskState['searchByFace']>((args) =>
    track<FaceSearchResult>('face_search', () => api.searchByFace(args), (error) => ({ ok: false, matches: [], error })), [track])

  const cancel = useCallback(async () => {
    if (!busy.current) return
    cancelled.current = true
    setRunning((r) => r && { ...r, cancelling: true })
    try {
      await api.cancelTask()
    } catch (err) {
      cancelled.current = false
      setRunning((r) => r && { ...r, cancelling: false })
      throw err
    }
  }, [])

  return { running, run, searchByFace, track, quiet, cancel }
}
