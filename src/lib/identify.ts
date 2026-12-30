import type { IdentifyCandidate, IdentifyItem, IdentifyStatus, MediaIdentity, MediaItem } from '../types'

/** 单次反查的视频上限，与后端一致 */
export const IDENTIFY_LIMIT = 30

/** 联网反查会发出哪些内容；AVScan 要上传画面，必须如实写明。 */
export const webHint = (useAvscan: boolean) => useAvscan
  ? '搜索 API 仅发送演员名与清洗后的关键词、画面特征；AVScan 会上传抽取的画面。都不发送文件路径'
  : '仅发送演员名与清洗后的关键词、画面特征，不发送文件路径与画面'

export const STATUS: Record<IdentifyStatus, { label: string; tone: string }> = {
  matched: { label: '已读到番号', tone: 'bg-ok/[0.14] text-ok' },
  candidates: { label: '有候选', tone: 'bg-accent/[0.14] text-accent' },
  unresolved: { label: '未定位番号', tone: 'bg-src-plot/[0.16] text-src-plot' },
  failed: { label: '无法处理', tone: 'bg-danger/[0.14] text-danger' },
}
export const statusOf = ({ status, candidates }: IdentifyItem): IdentifyStatus =>
  status in STATUS ? (status as IdentifyStatus) : candidates.length ? 'candidates' : 'unresolved'

export const LEVEL = {
  high: { label: '置信度高', tone: 'bg-ok/[0.14] text-ok' },
  medium: { label: '置信度中', tone: 'bg-accent/[0.14] text-accent' },
  low: { label: '置信度低', tone: 'bg-src-plot/[0.16] text-src-plot' },
}
/** 引擎返回文字等级；数字按 0–1 折算，识别不了的一律算低。 */
export function levelOf(confidence: IdentifyCandidate['confidence']): keyof typeof LEVEL {
  if (typeof confidence === 'number') return confidence >= 0.75 ? 'high' : confidence >= 0.45 ? 'medium' : 'low'
  return confidence === 'high' || confidence === 'medium' ? confidence : 'low'
}

/** 采纳第几个候选，或只写入认出的演员、画面描述 */
export type IdentityChoice = number | 'actor' | 'visual'
export const choiceKey = (item: IdentifyItem, choice: IdentityChoice) => `${item.contentKey}|${choice}`

const names = (actor: string) => actor.split(/[、,，/]/).map((s) => s.trim()).filter(Boolean)

/**
 * 决定要写入的字段。后端会用非空字段覆盖原值，而剧情提示只是摘要，
 * 所以已有剧情简介时不写；written 是本次反查先前写入的剧情，允许替换。
 * 画面描述写入独立的 caption 字段，与剧情简介互不影响。
 */
export function identityFor(item: IdentifyItem, choice: IdentityChoice, current?: MediaItem, written?: string) {
  const { contentKey } = item
  const existing = current?.plotSummary.trim() ?? ''
  const locked = !!existing && existing !== written
  let identity: MediaIdentity
  let note = ''
  if (choice === 'actor') {
    identity = { contentKey, actor: [...new Set([...names(current?.actor ?? ''), ...item.detectedActors])].join('、') }
  } else if (choice === 'visual') {
    const caption = item.visualSummary.trim()
    const old = current?.caption.trim()
    identity = { contentKey, caption }
    if (old && old !== caption) note = '原来的画面描述已替换'
  } else {
    const { code, title, actor, plotHint } = item.candidates[choice]
    const plot = plotHint.trim()
    identity = { contentKey, code, title, actor }
    if (locked && plot && plot !== existing) note = '原有剧情简介已保留'
    if (!locked && existing && !plot) note = '这个候选没有剧情提示，之前写入的内容仍保留在剧情简介里'
    if (plot && !locked) identity.plotSummary = plot
  }
  return { identity, note }
}

/** 文件已人工锁定，后端拒绝了这次写入；changes 说明强制覆盖会替换什么。 */
export class LockedError extends Error {
  constructor(readonly changes: string[]) {
    super('这个文件已人工锁定')
  }
}

/** 后端只返回说明文字，没有错误码。 */
export const isLockedRefusal = (message: string) => message.includes('已人工锁定')

/** 强制覆盖时会被换掉的内容，与后端的判断一致：只看演员、剧情与画面描述。 */
export function lockedChanges(identity: MediaIdentity, current?: MediaItem): string[] {
  const fields = [['actor', '演员'], ['plotSummary', '剧情简介'], ['caption', '画面描述']] as const
  return fields.flatMap(([field, label]) => {
    const [from, to] = [current?.[field].trim(), identity[field]?.trim()]
    return from && to && from !== to ? [`${label}「${from}」→「${to}」`] : []
  })
}
