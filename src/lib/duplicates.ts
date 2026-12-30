import type { DuplicatePersonPair, DuplicatePersonSummary, FacePerson } from '../types'

export interface DuplicateItem {
  key: string
  pair: DuplicatePersonPair
  /** 合并后保留的主名 */
  targetId: number
  picked: boolean
  /** 其中一人已并入别人时的说明 */
  note?: string
  error?: string
}

/** 引擎把不低于这个相似度的候选直接列为高置信 */
const VERY_SIMILAR = 0.52

const CHIP = {
  confirmed: { label: '联网证实同人', tone: 'bg-ok/[0.14] text-ok' },
  overlap: { label: '名称重叠', tone: 'bg-src-vlm/[0.14] text-src-vlm' },
  similar: { label: '高度相似', tone: 'bg-accent/[0.14] text-accent' },
  fair: { label: '较为相似', tone: 'bg-src-plot/[0.14] text-src-plot' },
  weak: { label: '相似度偏低', tone: 'bg-hover text-muted' },
}

/** 一对候选的判断依据；没有任何强依据时给出相似程度。 */
export function badgesOf({ webVerdict, nameOverlap, faceSim, confidence }: DuplicatePersonPair) {
  const strong = [
    webVerdict === 'confirmed' && CHIP.confirmed,
    nameOverlap && CHIP.overlap,
    faceSim >= VERY_SIMILAR && CHIP.similar,
  ].filter((chip) => !!chip)
  return strong.length ? strong : [confidence === 'low' ? CHIP.weak : CHIP.fair]
}

export const summaryOf = (p: FacePerson): DuplicatePersonSummary =>
  ({ personId: p.personId, name: p.name, coverFaceId: p.coverFaceId, mediaCount: p.fileCount, faceCount: p.faceCount })

export const duplicateItems = (pairs: DuplicatePersonPair[]): DuplicateItem[] => pairs.map((pair) => {
  const [a, b] = [pair.personA.personId, pair.personB.personId]
  return { key: `${a}-${b}`, pair, targetId: pair.suggestedTargetId === b ? b : a, picked: pair.confidence === 'high' }
})

export function sidesOf({ pair: { personA, personB }, targetId }: DuplicateItem) {
  return targetId === personB.personId ? { target: personB, source: personA } : { target: personA, source: personB }
}

/** 有人并入 target 后更新其余候选：旧编号换成 target，已归为同一人的移除，变得相同的只留一对（优先已勾选的）。 */
export function absorb(items: DuplicateItem[], target: DuplicatePersonSummary, sources: DuplicatePersonSummary[]): DuplicateItem[] {
  const gone = new Map(sources.map((s) => [s.personId, s.name]))
  const left = new Map<string, DuplicateItem>()
  for (const old of items) {
    const { personA, personB } = old.pair
    const lost = [personA, personB].find((p) => gone.has(p.personId))
    const next = (p: DuplicatePersonSummary) => (gone.has(p.personId) ? target : p)
    const pair = { ...old.pair, personA: next(personA), personB: next(personB) }
    const ids = [pair.personA.personId, pair.personB.personId]
    if (ids[0] === ids[1]) continue
    const item = lost ? {
      ...old, pair, error: undefined, targetId: gone.has(old.targetId) ? target.personId : old.targetId,
      note: `「${lost.name}」已并入「${target.name}」，相似度与依据来自合并前`,
    } : old
    const key = ids.sort((a, b) => a - b).join('-')
    if (!left.has(key) || (item.picked && !left.get(key)!.picked)) left.set(key, item)
  }
  return [...left.values()]
}

/** 用最新的人物资料更新名字与数量；上次还在、现在消失的人物已被合并或清理，相关候选一并移除。 */
export function syncPeople(items: DuplicateItem[], people: ReadonlyMap<number, FacePerson>, before: ReadonlyMap<number, FacePerson>): DuplicateItem[] {
  const fresh = (old: DuplicatePersonSummary): DuplicatePersonSummary => {
    const p = people.get(old.personId)
    return p ? summaryOf(p) : old
  }
  const exists = ({ personId }: DuplicatePersonSummary) => people.has(personId) || !before.has(personId)
  return items.filter(({ pair }) => exists(pair.personA) && exists(pair.personB))
    .map((item) => ({ ...item, pair: { ...item.pair, personA: fresh(item.pair.personA), personB: fresh(item.pair.personB) } }))
}
