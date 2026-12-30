import { useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { foldName } from '../lib/names'
import type { FacePerson } from '../types'

export interface PersonNames {
  names: ReadonlySet<string>
  /** 折算后的人名（见 foldName）→ 出生年份，只含有档案的 */
  birthYears: ReadonlyMap<string, number>
}

const NONE: PersonNames = { names: new Set(), birthYears: new Map() }

function collect(list: FacePerson[]): PersonNames {
  const birthYears = new Map<string, number>()
  const clashes = new Set<string>()
  for (const { name, birthYear } of list) {
    if (!name || !birthYear) continue
    const key = foldName(name)
    if ((birthYears.get(key) ?? birthYear) !== birthYear) clashes.add(key)
    birthYears.set(key, birthYear)
  }
  // 同名人物的年份不一致，认不出是哪一位，不拿来推算
  clashes.forEach((key) => birthYears.delete(key))
  return { names: new Set(list.map((p) => p.name).filter(Boolean)), birthYears }
}

/** 人脸库里已命名的人物与出生年份。改名、合并都在别的页面进行，每次回到本页时重新读取。 */
export function usePersonNames(dbPath: string, revision: number, active: boolean): PersonNames {
  const [people, setPeople] = useState(NONE)
  useEffect(() => {
    if (!active) return
    let live = true
    api.facePersons(null).then(
      (list) => live && setPeople(collect(list)),
      // 只影响「看人物」入口与拍摄年龄，读不到就不显示
      () => live && setPeople(NONE),
    )
    return () => {
      live = false
    }
  }, [dbPath, revision, active])
  return people
}
