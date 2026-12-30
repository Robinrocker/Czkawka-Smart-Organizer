import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { FaceSample } from '../types'

const STEP = 400

/** 一个人物的人脸样本，按清晰度从高到低。后端只支持上限，继续加载时提高上限重新读取。 */
export function usePersonFaces(personId: number, revision: number) {
  const [faces, setFaces] = useState<FaceSample[]>()
  const [limit, setLimit] = useState(STEP)
  const [error, setError] = useState('')
  const seq = useRef(0)

  useEffect(() => {
    const id = ++seq.current
    // 多取一条，用来判断后面还有没有
    api.personFaces(personId, limit + 1).then(
      (list) => {
        if (id !== seq.current) return
        setFaces(list)
        setError('')
      },
      (err) => id === seq.current && setError(errorText(err)),
    )
  }, [personId, limit, revision])

  const loadMore = useCallback(() => setLimit((n) => n + STEP), [])
  return { faces: faces?.slice(0, limit), more: !!faces && faces.length > limit, error, loadMore }
}
