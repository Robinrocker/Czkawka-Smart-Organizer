import { useMemo } from 'react'
import type { AppConfig } from '../types'

/** 当前目录范围，null 表示全库。切换主题也会换一个 config 对象，按内容比较才不会白白重查。 */
export function useRoots(config: AppConfig): string[] | null {
  const key = JSON.stringify(config.roots)
  return useMemo(() => {
    const list = JSON.parse(key) as string[]
    return list.length ? list : null
  }, [key])
}
