import { useState } from 'react'
import { api } from '../lib/ipc'
import { fileProblem } from '../lib/rename'
import type { AvscanMatchItem, MediaItem, VideoFrameResult } from '../types'

export interface AvscanFound {
  results: AvscanMatchItem[]
  /** 搜的是视频哪一刻的画面，秒；图片没有 */
  at?: number
}

/** 用当前画面到 AVScan 搜番号：视频直接用已抽好的那一帧，图片交给后端读取。失败时保留上一次的结果。 */
export function useAvscanSearch(item: MediaItem, frame?: VideoFrameResult) {
  const [found, setFound] = useState<AvscanFound>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const video = item.fileType === 'video'

  const search = async () => {
    if (loading || (video && !frame)) return
    setLoading(true)
    setError('')
    try {
      const { ok, results, error: reason } = await api.searchFrameAvscan(frame ? { dataUrl: frame.dataUrl } : { path: item.fullPath })
      if (!ok) throw new Error(reason || 'AVScan 没有返回结果')
      setFound({ results, at: frame?.timestampSec })
    } catch (err) {
      setError(fileProblem(err, item))
    }
    setLoading(false)
  }
  return { found, loading, error, search }
}

export type AvscanSearchState = ReturnType<typeof useAvscanSearch>
