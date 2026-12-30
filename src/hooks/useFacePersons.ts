import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { FacePerson } from '../types'

/** 范围内的全部人物。按名字查找在本地进行，合并与改名时才能看到完整名单。 */
export function useFacePersons(roots: string[] | null, dbPath: string) {
  const [persons, setPersons] = useState<FacePerson[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const seq = useRef(0)

  /** 返回最新名单；失败或已被更新的读取取代时为 undefined。 */
  const reload = useCallback(async () => {
    const id = ++seq.current
    setLoading(true)
    try {
      const list = await api.facePersons(roots)
      if (id !== seq.current) return
      setPersons(list)
      setError('')
      return list
    } catch (err) {
      if (id === seq.current) setError(errorText(err))
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, [roots])
  useEffect(() => void reload(), [reload, dbPath])

  /** 单项写入成功后就地更新，不必等重新读取 */
  const patch = useCallback((personId: number, part: Partial<FacePerson>) => {
    setPersons((list) => list.map((p) => (p.personId === personId ? { ...p, ...part } : p)))
  }, [])

  return { persons, loading, error, reload, patch }
}
