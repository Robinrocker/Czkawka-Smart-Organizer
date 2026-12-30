import { cx } from '../lib/utils'
import type { MediaItem, MosaicStatus, SubtitleKind } from '../types'

const SUBTITLES: Record<Exclude<SubtitleKind, ''>, { label: string; hint: string }> = {
  external: { label: '外挂字幕', hint: '外挂字幕：视频旁边有字幕文件' },
  embedded: { label: '内封字幕', hint: '内封字幕：字幕轨封装在视频里' },
  hardsub: { label: '硬字幕', hint: '硬字幕：字幕直接印在画面上' },
  none: { label: '无字幕', hint: '上次扫描没有发现字幕' },
}

const UNCENSORED = 'bg-rose-500/[0.13] text-rose-700 dark:text-rose-300'
const SUBTITLED = 'bg-ok/[0.14] text-ok'
const PLAIN = 'bg-hover text-muted'

/** 详情里的码制徽章，未知时不显示。 */
export function MosaicBadge({ status }: { status?: MosaicStatus }) {
  if (!status) return null
  return <span className={cx(DETAIL, status === 'uncensored' ? UNCENSORED : PLAIN)}>{status === 'uncensored' ? '无码' : '有码'}</span>
}

/** 详情里的字幕状态徽章，没扫描过时不显示。 */
export function SubtitleBadge({ kind }: { kind?: SubtitleKind }) {
  if (!kind) return null
  return <span title={SUBTITLES[kind].hint} className={cx(DETAIL, kind === 'none' ? PLAIN : SUBTITLED)}>{SUBTITLES[kind].label}</span>
}

const DETAIL = 'inline-flex h-5 shrink-0 select-none items-center rounded-md px-1.5 text-2xs font-medium'
const SMALL = 'inline-flex h-4 shrink-0 select-none items-center rounded px-1 text-2xs font-medium'

/** 卡片与列表里的小标签：只标出无码与有字幕的视频，其余在详情里看。 */
export function AttributeTags({ item: { fileType, mosaicStatus, subtitleStatus } }: { item: MediaItem }) {
  if (fileType !== 'video') return null
  return (
    <>
      {mosaicStatus === 'uncensored' && <span className={cx(SMALL, UNCENSORED)}>无码</span>}
      {subtitleStatus && subtitleStatus !== 'none' && <span title={SUBTITLES[subtitleStatus].hint} className={cx(SMALL, SUBTITLED)}>字幕</span>}
    </>
  )
}
