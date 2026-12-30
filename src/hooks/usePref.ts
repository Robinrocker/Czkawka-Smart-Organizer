import { useCallback, useState } from 'react'
import { loadPref, savePref } from '../lib/utils'

/** 会写入本地偏好的界面状态。 */
export function usePref<T>(key: string, fallback: T) {
  const [value, setValue] = useState(() => loadPref(key, fallback))
  const update = useCallback((next: T) => {
    setValue(next)
    savePref(key, next)
  }, [key])
  return [value, update] as const
}
