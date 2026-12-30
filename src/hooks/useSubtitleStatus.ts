import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { SubtitleStatus } from '../types'

export interface SubtitleCheck {
  path: string
  status?: SubtitleStatus
  error?: string
}

/** 视频的外挂字幕；path 为空时不检查，revision 递增后重新读取。正在检查时为 undefined。 */
export function useSubtitleStatus(path: string | undefined, revision: number): SubtitleCheck | undefined {
  const [check, setCheck] = useState<SubtitleCheck>()
  const seq = useRef(0)
  useEffect(() => {
    const id = ++seq.current
    if (!path) return
    // 快速切换文件时，只认最后一次的结果
    const settle = (next: SubtitleCheck) => id === seq.current && setCheck(next)
    api.checkMediaSubtitles(path).then(
      (status) => settle({ path, status }),
      (err) => settle({ path, error: errorText(err) }),
    )
  }, [path, revision])
  return check?.path === path ? check : undefined
}
