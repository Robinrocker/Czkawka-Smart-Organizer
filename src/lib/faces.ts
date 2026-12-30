import type { FacePerson, FaceSample, PersonProfile, SortDir } from '../types'
import { sameTag } from './utils'

/** 聚类阈值：两张脸达到这个相似度才归为同一人，与引擎默认值一致。 */
export const CLUSTER_THRESHOLD = 0.48

/** 查同人的相似度门槛，与引擎默认值一致。不同艺名的照片差异较大，比聚类阈值宽松。 */
export const DUPLICATE_SIM = 0.38

/** 一次以脸搜图最多返回的文件数 */
export const MATCH_LIMIT = 200

export const personLabel = ({ personId, name }: Pick<FacePerson, 'personId' | 'name'>) => name || `未命名 #${personId}`

/** 样本按正面清晰度排列；旧版扫描的样本没有这个分数，退回检测置信度。 */
export const sampleScore = ({ quality, detScore }: Pick<FaceSample, 'quality' | 'detScore'>) =>
  `${quality ? '正面清晰度' : '清晰度'} ${Math.round((quality || detScore) * 100)}%`

/** 手动抽帧时「清晰」的下限：遮眼与严重侧脸都低于这个分数，与引擎挑选头像的门槛一致。 */
export const CLEAR_QUALITY = 0.45

/** 合并时默认保留已命名的人物；同等条件下保留人脸最多的。 */
export const defaultTarget = (persons: FacePerson[]): FacePerson | undefined =>
  [...persons].sort((a, b) => Number(!!b.name) - Number(!!a.name) || b.faceCount - a.faceCount)[0]

/** 手动抽帧时连拍的范围：指定时刻前后各多少秒。 */
export const BURST_RADIUS = 0.8

/** 档案数值的合理范围，与引擎联网补全及后端保存时的校验一致。 */
export const PROFILE_LIMITS = {
  birthYear: [1960, 2010], heightCm: [130, 200], weightKg: [35, 120], bustCm: [60, 140], waistCm: [40, 100], hipCm: [65, 140],
} as const

/** 罩杯只取字母，识别不出时为空串。 */
export const cupLetter = (cup: string) => /[A-Z]/.exec(cup.toUpperCase())?.[0] ?? ''

/** “1999年 · 160cm · 45kg · B88(E) / W58 / H86”；缺少的部分省略，全部没有时为空串。 */
export function profileText({ birthYear, heightCm, weightKg, bustCm, waistCm, hipCm, cup }: Omit<PersonProfile, 'profileNote' | 'profileTags'>): string {
  const letter = cupLetter(cup)
  const sizes = [bustCm && `B${bustCm}${letter && `(${letter})`}`, waistCm && `W${waistCm}`, hipCm && `H${hipCm}`].filter(Boolean).join(' / ')
  return [birthYear && `${birthYear}年`, heightCm && `${heightCm}cm`, weightKg && `${weightKg}kg`, sizes, !bustCm && letter && `${letter} Cup`].filter(Boolean).join(' · ')
}

/** 个人特点最多保存几个，与后端一致 */
export const PROFILE_TAG_MAX = 10

/** 点选用的常见特点 */
export const PROFILE_TAG_PRESETS = ['高颜值', '娇小', '高挑', '甜美', '冷艳', '御姐', '知性', '气质', '短发', '长发', '丰满', '纤细']

export const PROFILE_TAG_SEPARATOR = /[,，、;；\s]+/

/** 把输入并进已有的特点；逗号、顿号、分号与空格都算分隔，清洗规则与后端一致，不分大小写去重。 */
export function mergeProfileTags(tags: string[], text: string): string[] {
  const out = [...tags]
  for (const raw of text.split(PROFILE_TAG_SEPARATOR)) {
    const tag = raw.replace(/^[#＃]+/, '').replace(/^[。."'“”]+|[。."'“”]+$/g, '')
    if (tag && !out.some((t) => sameTag(t, tag))) out.push(tag)
  }
  return out
}

/** 按名字或个人特点查找；用空格或顿号隔开多个词时须全部符合。needle 须为小写。 */
export function matchesPerson(person: FacePerson, needle: string): boolean {
  const texts = [personLabel(person), ...(person.profileTags ?? [])].map((text) => text.toLowerCase())
  const has = (word: string) => texts.some((text) => text.includes(word))
  return has(needle) || needle.split(PROFILE_TAG_SEPARATOR).every(has)
}

export type PersonSortBy = 'works' | 'rating' | 'height' | 'birth'
export type CupFilter = 'all' | 'ac' | 'de' | 'f'

export const PERSON_SORTS: Array<{ value: PersonSortBy; label: string }> = [
  { value: 'works', label: '作品数' }, { value: 'rating', label: '评分' }, { value: 'height', label: '身高' }, { value: 'birth', label: '出生年份' },
]

export const CUP_OPTIONS: Array<{ value: CupFilter; label: string }> = [
  { value: 'all', label: '全部' }, { value: 'ac', label: 'A–C' }, { value: 'de', label: 'D–E' }, { value: 'f', label: 'F+' },
]

const SORT_VALUE: Record<PersonSortBy, (person: FacePerson) => number | null> = {
  works: (p) => p.fileCount,
  rating: (p) => p.rating || null,
  height: (p) => p.heightCm,
  birth: (p) => p.birthYear,
}

/** 没有评分或资料的始终排在最后；数值相同时保持后端给出的顺序（作品多的在前）。 */
export function sortPersons(persons: FacePerson[], by: PersonSortBy, dir: SortDir): FacePerson[] {
  const value = SORT_VALUE[by]
  const sign = dir === 'asc' ? 1 : -1
  return [...persons].sort((x, y) => {
    const [a, b] = [value(x), value(y)]
    if (a === null || b === null) return Number(a === null) - Number(b === null)
    return (a - b) * sign
  })
}

export function matchesCup(cup: string, filter: CupFilter): boolean {
  if (filter === 'all') return true
  const letter = cupLetter(cup)
  return !!letter && (letter <= 'C' ? 'ac' : letter <= 'E' ? 'de' : 'f') === filter
}
