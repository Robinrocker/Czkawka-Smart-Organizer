import type { MediaItem } from '../types'
import { sameTag } from './utils'

export interface SourceMeta {
  label: string
  dot: string
  chip: string
}

/** 展示顺序即优先级，键名与 media_tag_engine.py 的 SOURCES 一致。 */
export const SOURCES: Record<string, SourceMeta> = {
  manual: { label: '手动 Tag', dot: 'bg-src-manual', chip: 'bg-src-manual/[0.12] text-src-manual' },
  vlm_caption: { label: 'Chat4B 视觉', dot: 'bg-src-vlm', chip: 'bg-src-vlm/[0.12] text-src-vlm' },
  plot_tag: { label: '剧情 Tag', dot: 'bg-src-plot', chip: 'bg-src-plot/[0.12] text-src-plot' },
  nfo: { label: 'NFO 资料', dot: 'bg-src-nfo', chip: 'bg-src-nfo/[0.12] text-src-nfo' },
  embed_auto: { label: '向量自动', dot: 'bg-src-auto', chip: 'bg-src-auto/[0.12] text-src-auto' },
}

/** 剧情来源徽章；没有记录来源的旧剧情不显示。 */
export const PLOT_SOURCES: Record<string, { label: string; chip: string }> = {
  local_av: { label: '本地音画生成', chip: 'bg-src-vlm/[0.12] text-src-vlm' },
  web: { label: '联网资料', chip: 'bg-src-plot/[0.12] text-src-plot' },
  nfo: { label: '本地 NFO', chip: 'bg-src-nfo/[0.12] text-src-nfo' },
  manual: { label: '人工编辑', chip: 'bg-src-manual/[0.12] text-src-manual' },
}

export const sourceMeta = (source: string): SourceMeta =>
  SOURCES[source] ?? { label: source, dot: 'bg-faint', chip: 'bg-hover text-muted' }

/** 按来源分组；同一标签有多个来源时会出现在每个来源下。 */
export function groupBySource(item: MediaItem): Array<{ source: string; tags: string[] }> {
  const groups = new Map<string, string[]>(Object.keys(SOURCES).map((s) => [s, []]))
  for (const tag of item.tags) {
    for (const source of item.tagSources[tag] ?? ['embed_auto']) {
      if (!groups.has(source)) groups.set(source, [])
      groups.get(source)!.push(tag)
    }
  }
  return [...groups].filter(([, tags]) => tags.length).map(([source, tags]) => ({ source, tags }))
}

export const manualTagsOf = (item: MediaItem) =>
  item.tags.filter((t) => item.tagSources[t]?.includes('manual'))

/** 在本地副本上追加手动标签，规则与引擎一致：标签不分大小写，同名标签只补来源。 */
export function withManualTags(item: MediaItem, tags: string[]): MediaItem {
  const next = { ...item, tags: [...item.tags], tagSources: { ...item.tagSources } }
  for (const tag of tags) {
    const known = next.tags.find((t) => sameTag(t, tag))
    if (!known) next.tags.unshift(tag)
    const name = known ?? tag
    const sources = next.tagSources[name] ?? []
    if (!sources.includes('manual')) next.tagSources[name] = ['manual', ...sources]
  }
  return next
}

/** 只移除手动来源；其它来源仍在时标签保留。 */
export function withoutManualTags(item: MediaItem, tags: string[]): MediaItem {
  const next = { ...item, tagSources: { ...item.tagSources } }
  next.tags = item.tags.filter((name) => {
    if (!tags.some((t) => sameTag(t, name))) return true
    const rest = (item.tagSources[name] ?? []).filter((s) => s !== 'manual')
    if (rest.length) next.tagSources[name] = rest
    else delete next.tagSources[name]
    return rest.length > 0
  })
  return next
}
