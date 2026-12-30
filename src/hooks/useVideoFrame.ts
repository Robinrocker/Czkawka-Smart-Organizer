import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { fileProblem } from '../lib/rename'
import type { MediaItem, VideoFrameResult } from '../types'

/**
 * 按时间点抽取单帧高清画面，打开时先抽一帧。
 * 后端一次只抽一帧且排队也计入超时，所以同时只发一个请求：等待期间又选了别处，就只抽最后选的那一处。
 */
export function useVideoFrame(item: MediaItem) {
  const video = item.fileType === 'video'
  const [frame, setFrame] = useState<VideoFrameResult>()
  /** 滑块所在时刻，秒；抽帧完成后以实际抽到的时刻为准 */
  const [position, setPosition] = useState<number>()
  const [loading, setLoading] = useState(video)
  const [error, setError] = useState('')
  const latest = useRef(item)
  latest.current = item
  /** 每次选择时刻递增，序号对不上的结果一律丢弃 */
  const seq = useRef(0)
  const next = useRef<{ id: number; at?: number }>(undefined)
  const job = useRef<Promise<void>>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // 抽到画面前先用媒体库里记录的时长
  const duration = frame?.duration || item.duration || 0

  const drain = async () => {
    while (next.current) {
      const { id, at } = next.current
      next.current = undefined
      try {
        const result = await api.extractVideoFrame({ path: latest.current.fullPath, ...(at !== undefined && { timestampSec: at }) })
        if (id !== seq.current) continue
        setFrame(result)
        setPosition(result.timestampSec)
      } catch (err) {
        if (id !== seq.current) continue
        setError(fileProblem(err, latest.current))
      }
      setLoading(false)
    }
    job.current = undefined
  }
  const start = () => {
    clearTimeout(timer.current)
    timer.current = undefined
    job.current ??= drain()
  }
  /** 不传时刻时由后端选取开头附近的一帧；拖动中传入 delay，停稳后才抽取。 */
  const seek = (at?: number, delay = 0) => {
    const to = at === undefined ? undefined : Math.min(Math.max(at, 0), duration)
    next.current = { id: ++seq.current, at: to }
    setPosition(to)
    setLoading(true)
    setError('')
    clearTimeout(timer.current)
    timer.current = setTimeout(start, delay)
  }
  /** 松手时不再等待 */
  const flush = () => {
    if (timer.current !== undefined) start()
  }

  const begin = useRef(seek)
  begin.current = seek
  useEffect(() => {
    if (!video) return
    begin.current()
    return () => {
      clearTimeout(timer.current)
      seq.current++
      next.current = undefined
    }
  }, [video, item.contentKey])

  return {
    frame, duration, loading, error, seek, flush,
    at: position ?? 0,
    retry: () => seek(position),
    fail: (message: string) => setError(message),
    /** 等正在进行的抽帧结束：抽帧时文件被占用，Windows 上无法改名 */
    idle: async () => {
      flush()
      await job.current
    },
  }
}

export type VideoFrameState = ReturnType<typeof useVideoFrame>
