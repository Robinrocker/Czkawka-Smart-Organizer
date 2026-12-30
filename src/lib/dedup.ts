// 查重分组的纯逻辑：保留项、批量勾选护栏与统计。规则与引擎一致，执行时引擎还会逐个复核。
import type { DedupFile, DedupFileType, DedupGroup, MediaItem } from '../types'

export const FILE_TYPES: DedupFileType[] = ['全部文件', '仅图片/RAW', '仅视频', '仅图片+视频', '仅文档/压缩包']

const IMAGE = new Set('jpg jpeg png gif webp heic heif tif tiff bmp raw cr2 cr3 nef arw dng'.split(' '))
const VIDEO = new Set('mp4 mov avi mkv m4v webm mts'.split(' '))

const extOf = (name: string) => (/\.([^.\\/]+)$/.exec(name)?.[1] ?? '').toLowerCase()

export function kindOf(name: string): MediaItem['fileType'] {
  const ext = extOf(name)
  return IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : 'other'
}

export const keeper = (g: DedupGroup): DedupFile | undefined => g.files[g.keepIndex]
/** 引擎只隔离与保留项扩展名相同的副本，其余原样留下 */
export const movable = (g: DedupGroup, file: DedupFile) => {
  const keep = keeper(g)
  return !!keep && file !== keep && extOf(file.name) === extOf(keep.name)
}
export const copiesOf = (g: DedupGroup) => g.files.filter((f) => movable(g, f))

/** U 盘在引擎里是“可移动或未知” */
export const isExternal = (bus: string) => /usb|可移动/i.test(bus)
export const hasExternal = (g: DedupGroup) => g.files.some((f) => isExternal(f.bus))
/** 除了确认是内置的磁盘，其余都要用户放行，引擎执行时也按此拒绝 */
export const needsRelease = (g: DedupGroup) => g.files.some((f) => !/^(nvme|sata)$/i.test(f.bus))
/** 引擎不允许其他盘上的快捷方式指向外接盘，拔盘后就打不开了 */
export const keepsOnExternal = (g: DedupGroup) => g.crossDrive && isExternal(keeper(g)?.bus ?? '')

export const isReview = (g: DedupGroup) => g.aiStatus === '待复核'

export type TickBlock = '没有同扩展名副本' | '保留原件在外接盘' | '涉及外接或未知磁盘'

/** 不允许勾选的原因；空串表示可以勾选。 */
export function tickBlock(g: DedupGroup, allowUsb: boolean): TickBlock | '' {
  if (!copiesOf(g).length) return '没有同扩展名副本'
  if (needsRelease(g) && !allowUsb) return '涉及外接或未知磁盘'
  return keepsOnExternal(g) ? '保留原件在外接盘' : ''
}

/** 批量勾选更严格：程序目录、U 盘与类型不明的磁盘只能逐组确认。 */
function bulkBlock(g: DedupGroup, allowUsb: boolean): string {
  return tickBlock(g, allowUsb)
    || (g.nearProgram ? '附近有程序' : '')
    || (g.files.every((f) => /^(nvme|sata|usb)$/i.test(f.bus)) ? '' : '磁盘类型不明')
}

/** 统一后端数据：保留标记与下标一致，且不会默认勾选受保护的组。 */
export function normalize(g: DedupGroup, allowUsb: boolean): DedupGroup {
  const keepIndex = g.files[g.keepIndex] ? g.keepIndex : Math.max(0, g.files.findIndex((f) => f.isKeep))
  const next = {
    ...g, keepIndex,
    aiStatus: !g.aiStatus || g.aiStatus === '—' ? '规则' : g.aiStatus,
    files: g.files.map((f, i) => ({ ...f, isKeep: i === keepIndex })),
  }
  return { ...next, selected: g.selected && !tickBlock(next, allowUsb) }
}

/** 人工改选保留项；默认取消勾选，避免沿用改选之前的确认。 */
export function withKeep(g: DedupGroup, keepIndex: number, selected = false): DedupGroup {
  return {
    ...g, keepIndex, selected, aiStatus: '人工', aiReason: '',
    files: g.files.map((f, i) => ({ ...f, isKeep: i === keepIndex })),
  }
}

/** 合并 AI 结果：人工指定的不动；保留项被改选或转为待复核的取消勾选。 */
export function mergeAnalyzed(current: DedupGroup[], analyzed: DedupGroup[], allowUsb: boolean): DedupGroup[] {
  const byId = new Map(analyzed.map((g) => [g.id, g]))
  return current.map((old) => {
    const raw = byId.get(old.id)
    if (!raw || old.aiStatus === '人工') return old
    const next = normalize(raw, allowUsb)
    return { ...next, selected: old.selected && !isReview(next) && keeper(next)?.path === keeper(old)?.path }
  })
}

export type DedupFilter = 'all' | 'same' | 'cross' | 'review' | 'selected'

export const FILTERS: Array<{ value: DedupFilter; label: string; match(g: DedupGroup): boolean }> = [
  { value: 'all', label: '全部组', match: () => true },
  { value: 'same', label: '同盘组', match: (g) => !g.crossDrive },
  { value: 'cross', label: '跨盘组', match: (g) => g.crossDrive },
  { value: 'review', label: '待复核', match: isReview },
  { value: 'selected', label: '已勾选', match: (g) => g.selected },
]

export type BulkKind = 'same' | 'cross' | 'review'

/** 在现有勾选上追加一批；返回新增数与各种保护原因跳过的数量。 */
export function bulkSelect(groups: DedupGroup[], kind: BulkKind, allowUsb: boolean) {
  const skipped = new Map<string, number>()
  let added = 0
  const match = FILTERS.find((f) => f.value === kind)!.match
  const next = groups.map((g) => {
    if (g.selected || !match(g)) return g
    const block = bulkBlock(g, allowUsb) || (kind !== 'review' && isReview(g) ? '待复核' : '')
    if (block) {
      skipped.set(block, (skipped.get(block) ?? 0) + 1)
      return g
    }
    added++
    return { ...g, selected: true }
  })
  return { groups: next, added, skipped }
}

export function totals(groups: DedupGroup[]) {
  let copies = 0
  let bytes = 0
  for (const g of groups) {
    const list = copiesOf(g)
    copies += list.length
    bytes += list.reduce((sum, f) => sum + (f.size || g.size), 0)
  }
  return { groups: groups.length, copies, bytes }
}

/** 整盘扫描时容易混进软件与工程目录，不允许批量勾选。 */
export const isWholeDisk = (roots: string[]) => roots.some((r) => /^[a-z]:[\\/]*$/i.test(r.trim()))

export type Tone = 'ok' | 'warn' | 'plain'

const VERDICTS: Record<string, [string, Tone]> = {
  same_source: ['图片同源', 'ok'],
  burst: ['局部有差异，疑似连拍', 'warn'],
  crop: ['局部有差异，疑似裁剪', 'warn'],
  local_diff: ['局部有差异', 'warn'],
  diff: ['有差异，需逐帧核对', 'warn'],
  unknown: ['未能完成像素复核', 'plain'],
}

/** 像素对比的判定；引擎给的是代号，也兼容直接返回说明文字。 */
export function verdictMeta(verdict: string): { label: string; tone: Tone } {
  const [label, tone] = VERDICTS[verdict] ?? [
    verdict || '未给出判定',
    /不同|不一致|有差异|连拍|裁剪/.test(verdict) ? 'warn' : /同源|一致|相同/.test(verdict) ? 'ok' : 'plain',
  ]
  return { label, tone }
}
