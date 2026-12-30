import type { MediaItem, MediaMetadataUpdate, MosaicStatus } from '../types'

export type MetaField = 'actor' | 'releaseYear' | 'mosaicStatus' | 'plotSummary' | 'caption'
type MetaValues = Record<Exclude<MetaField, 'mosaicStatus'>, string> & { mosaicStatus: MosaicStatus }

/** 编辑中的资料；base 是开始编辑时的内容，只提交改过的字段 */
export interface MetaDraft {
  base: MetaValues
  now: MetaValues
}

/** 发行年份的范围，与后端保存时的校验一致 */
export const YEAR_RANGE = [1970, 2030] as const

export function draftOf({ actor, releaseYear, mosaicStatus = '', plotSummary, caption }: MediaItem): MetaDraft {
  const base = { actor, releaseYear: releaseYear ? String(releaseYear) : '', mosaicStatus, plotSummary, caption }
  return { base, now: base }
}

/** 发行年份填得不对时不能保存；留空表示清除。 */
export function yearInvalid({ now: { releaseYear } }: MetaDraft): boolean {
  const text = releaseYear.trim()
  return !!text && !(/^\d{4}$/.test(text) && +text >= YEAR_RANGE[0] && +text <= YEAR_RANGE[1])
}

/** 联网也补不到剧情：没有番号，或已确认网上查无资料。 */
export const needsLocalPlot = ({ code, webStatus }: MediaItem) => !code || webStatus === 'not_found'

/** 改过的字段，首尾空白不计；清空的文本与改回未知的码制为空串，清空的年份为 null。 */
export function metaChanges({ base, now }: MetaDraft): Omit<MediaMetadataUpdate, 'contentKey' | 'manualLocked'> {
  const fields = Object.keys(base) as MetaField[]
  return Object.fromEntries(fields.filter((f) => now[f].trim() !== base[f].trim()).map((f) => {
    const text = now[f].trim()
    return [f, f === 'releaseYear' ? Number(text) || null : text]
  }))
}
