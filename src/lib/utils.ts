import type { MediaItem } from '../types'

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ')

export const fmt = (n: number) => n.toLocaleString('zh-CN')

/** 1503238553 → “1.4 GB”；没有数据时返回空串。 */
export function fmtSize(bytes?: number | null): string {
  if (bytes == null || bytes < 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit > 1 && value < 100 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** 秒 → “01:52:10”，不足一小时为 “03:20”。 */
export function fmtDuration(seconds?: number | null): string {
  if (!seconds || seconds < 0) return ''
  const total = Math.max(1, Math.round(seconds))
  const parts = [Math.floor(total / 60) % 60, total % 60]
  if (total >= 3600) parts.unshift(Math.floor(total / 3600))
  return parts.map((n) => String(n).padStart(2, '0')).join(':')
}

/** 视频中的时间点：135.4 → “02:15”。与时长不同，向下取整且 0 也有意义。 */
export function fmtMoment(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const parts = [Math.floor(total / 60) % 60, total % 60]
  if (total >= 3600) parts.unshift(Math.floor(total / 3600))
  return parts.map((n) => String(n).padStart(2, '0')).join(':')
}

/** 拍摄时的大致年龄；缺少年份，或算出来不在 18–70 岁（多半是资料有误）时为 null。 */
export function calcShootingAge(releaseYear?: number | null, birthYear?: number | null): number | null {
  if (!releaseYear || !birthYear) return null
  const age = releaseYear - birthYear
  return age >= 18 && age <= 70 ? age : null
}

const TIERS: Array<[number, string]> = [
  [4320, '8K'], [2160, '4K'], [1440, '1440p'], [1080, '1080p'], [720, '720p'], [576, '576p'], [480, '480p'], [360, '360p'],
]

/** 视频按常见档位显示（宽银幕、竖屏同样归档），图片显示像素尺寸。 */
export function fmtResolution({ fileType, width, height }: Pick<MediaItem, 'fileType' | 'width' | 'height'>): string {
  if (!width || !height) return ''
  if (fileType !== 'video') return `${width}×${height}`
  const lines = Math.max(Math.min(width, height), (Math.max(width, height) * 9) / 16)
  return TIERS.find(([min]) => lines >= min * 0.95)?.[1] ?? `${Math.min(width, height)}p`
}

export const fmtTime = (seconds?: number | null) =>
  seconds ? new Date(seconds * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }) : ''

export const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  return String(err)
}

/** 把输入拆成去重后的标签；支持中英文逗号、顿号、分号与换行。 */
export function splitTags(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/[,，、;；\n]+/)) {
    const tag = raw.trim()
    if (tag && !out.some((t) => sameTag(t, tag))) out.push(tag)
  }
  return out
}

/** 演员字段拆成人名，分隔符与后端一致。 */
export const splitActors = (actor: string) => actor.split(/[、，,/／]/).map((s) => s.trim()).filter(Boolean)

/** 去重后的演员名单。 */
export const uniqueActors = (actor: string) => [...new Set(splitActors(actor))]

const COMPILATION_WORDS = ['合集', '合輯', '精选', '精選', '総集編', '总集篇', '剪辑', '剪輯', '4時間', '8時間', '12時間', '全集']

/** 是否合集，规则与后端一致：至少四位演员、带「合集」「精选」标签，或文件名含合集字样。只用于改动资料后就地更新，以后端结果为准。 */
export function detectCompilation({ fullPath, actor, tags }: Pick<MediaItem, 'fullPath' | 'actor' | 'tags'>): boolean {
  const name = fullPath.split(/[\\/]/).pop()!
  return uniqueActors(actor).length >= 4 || tags.some((t) => t === '合集' || t === '精选')
    || COMPILATION_WORDS.some((word) => name.includes(word))
    || name.split(/[^\p{Alphabetic}\p{N}]+/u).some((word) => word.toLowerCase() === 'best')
}

export function loadPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`cso.${key}`)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

export function savePref(key: string, value: unknown) {
  try {
    localStorage.setItem(`cso.${key}`, JSON.stringify(value))
  } catch {
    // 偏好只是锦上添花，存不下就用默认值
  }
}

/** 有模态框打开。其中的按钮禁用后焦点会落到 body，单看事件目标认不出来。 */
export const modalOpen = () => !!document.querySelector('dialog[open]')

/** 有模态框、气泡面板或右键菜单打开。 */
export const overlayOpen = () =>
  [...document.querySelectorAll('dialog[open], [role=dialog], [role=menu]')].some((el) => el.checkVisibility())

/** 方向键在网格（或单列列表）中移动的条目数；不是方向键时为 0。 */
export function arrowStep(key: string, grid: HTMLElement | null): number {
  const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1
  return { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[key] ?? 0
}
