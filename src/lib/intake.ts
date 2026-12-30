import type { IntakeConfidence, IntakePlanItem, IntakeState, MediaItem } from '../types'

export type IntakeFilter = 'all' | 'selected' | 'high' | 'medium' | 'review' | 'manual' | 'created' | 'face'
export type IntakeView = 'group' | 'flat'

export const CONFIDENCE: Record<IntakeConfidence, string> = {
  high: '高置信', medium: '中置信', low: '低置信', review: '待复核', manual: '人工指定',
}

/** 低置信与没有去向的条目都需要人看一眼，归到「待复核」。 */
export const needsReview = (p: IntakePlanItem) => !p.targetDir || p.confidence === 'review' || p.confidence === 'low'
export const isManual = (p: IntakePlanItem) => p.manual || p.confidence === 'manual'
export const canSelect = (p: IntakePlanItem) => !!p.targetDir

export const INTAKE_FILTERS: Array<{ value: IntakeFilter; label: string; match(p: IntakePlanItem): boolean }> = [
  { value: 'all', label: '全部', match: () => true },
  { value: 'selected', label: '已勾选', match: (p) => p.selected },
  { value: 'high', label: '高置信', match: (p) => p.confidence === 'high' },
  { value: 'medium', label: '中置信', match: (p) => p.confidence === 'medium' },
  { value: 'review', label: '待复核', match: needsReview },
  { value: 'manual', label: '人工指定', match: isManual },
  { value: 'created', label: '新建目录', match: (p) => p.createDir },
  { value: 'face', label: '人脸命中', match: (p) => !!p.faceActor },
]

export function filterPlans(plans: IntakePlanItem[], filter: IntakeFilter, query: string): IntakePlanItem[] {
  const { match } = INTAKE_FILTERS.find((f) => f.value === filter)!
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return plans.filter((p) => {
    if (!match(p)) return false
    if (!words.length) return true
    const text = [p.relPath, p.name, p.targetRel, p.code, p.faceActor].join('\n').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

export const UNASSIGNED = '待复核（未指定目标）'

export interface PlanGroup {
  key: string
  created: boolean
  plans: IntakePlanItem[]
}

/** 按目标目录分组；没有去向的排在最前，其余按目录名。 */
export function groupPlans(plans: IntakePlanItem[]): PlanGroup[] {
  const groups = new Map<string, PlanGroup>()
  for (const plan of plans) {
    const key = plan.targetRel || UNASSIGNED
    const group = groups.get(key) ?? { key, created: false, plans: [] }
    group.plans.push(plan)
    group.created ||= plan.createDir
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) =>
    Number(b.key === UNASSIGNED) - Number(a.key === UNASSIGNED) || a.key.localeCompare(b.key, 'zh-CN'))
}

// ---------------------------------------------------------------- 路径

const trimSlash = (path: string) => path.replace(/[\\/]+$/, '')
/** 忽略大小写、斜杠方向与末尾斜杠。 */
export const pathKey = (path: string) => trimSlash(path.replace(/\//g, '\\')).toLowerCase()
export const joinPath = (base: string, rel: string) => `${trimSlash(base)}\\${rel.replace(/\//g, '\\')}`
const driveOf = (path: string) => /^([a-z]:|\\\\[^\\]+\\[^\\]+)/i.exec(path)?.[1].toLowerCase() ?? ''
export const isCrossDrive = (a: string, b: string) => driveOf(a) !== driveOf(b)

export interface TargetOption {
  path: string
  relPath: string
  count: number
  /** 计划里准备新建、磁盘上还没有的目录 */
  created: boolean
}

/** 可以改派到的目录：分类库里已有的，加上计划中准备新建的。 */
export function targetOptions({ categories, plans }: IntakeState): TargetOption[] {
  const options = new Map<string, TargetOption>()
  for (const { path, relPath, count } of categories) options.set(pathKey(path), { path, relPath, count, created: false })
  for (const p of plans) {
    if (!p.targetDir) continue
    const key = pathKey(p.targetDir)
    const known = options.get(key)
    if (!known) options.set(key, { path: p.targetDir, relPath: p.targetRel, count: 0, created: p.createDir })
  }
  return [...options.values()].sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN'))
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** 把输入整理成相对路径（可用斜杠分级）；名称不合法时说明原因。最终仍由后端校验。 */
export function parseNewDir(text: string): { rel: string; error: string } {
  const parts = text.trim().split(/[\\/]+/).map((part) => part.trim()).filter(Boolean)
  const bad = parts.find((part) => /[<>:"|?*\u0000-\u001f]/.test(part) || /\.$/.test(part) || RESERVED.test(part))
  return { rel: parts.join('/'), error: bad ? `「${bad}」不能用作 Windows 文件夹名` : '' }
}

// ---------------------------------------------------------------- 预览

const IMAGE = new Set('jpg jpeg png bmp gif webp tif tiff heic heif avif cr2 cr3 nef arw dng raf orf rw2 pef srw raw'.split(' '))
const VIDEO = new Set('mp4 mov mkv avi webm m4v mts m2ts wmv flv ts 3gp f4v rmvb rm mpg mpeg vob asf divx ogv iso'.split(' '))

/** 与后端 media_kind 的扩展名一致：类型对不上时，缩略图与预览会被拒绝。 */
export function planKind({ name, isDir }: Pick<IntakePlanItem, 'name' | 'isDir'>): MediaItem['fileType'] {
  const ext = isDir ? '' : /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? ''
  return IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : 'other'
}

/** 待入库的文件还没有媒体资料，凑成快速预览需要的样子。 */
export const planMedia = (plan: IntakePlanItem): MediaItem => ({
  contentKey: `plan-${plan.id}`, fullPath: plan.sourcePath, name: plan.name, fileType: planKind(plan), code: plan.code ?? '',
  actor: plan.faceActor ?? '', title: '', caption: '', plotSummary: '', tags: [], tagSources: {}, size: plan.size,
})

// ---------------------------------------------------------------- 汇总

export function summarize(plans: IntakePlanItem[]) {
  const created = new Map<string, number>()
  let bytes = 0
  let files = 0
  for (const p of plans) {
    bytes += p.size
    files += p.isDir ? p.fileCount : 1
    if (p.createDir) created.set(p.targetRel, (created.get(p.targetRel) ?? 0) + 1)
  }
  return {
    items: plans.length,
    files,
    bytes,
    targets: new Set(plans.map((p) => p.targetRel)).size,
    created: [...created].sort(([a], [b]) => a.localeCompare(b, 'zh-CN')),
  }
}
