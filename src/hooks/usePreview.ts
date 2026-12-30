import { useEffect, useState } from 'react'
import { cachedPreview, dropPreview, loadPreview, previewKey } from '../lib/previews'
import { errorText } from '../lib/utils'
import type { MediaItem, MediaPreviewResult } from '../types'

/** 按住方向键连翻时，停稳后才读取，避免给每个路过的视频都抽帧 */
const SETTLE = 120

/** 当前文件的高清预览；读取完成后预取 neighbors。 */
export function usePreview(item: MediaItem, neighbors: Array<MediaItem | undefined>) {
  const key = previewKey(item)
  const [settled, setSettled] = useState<{ key: string; result?: MediaPreviewResult; error?: string }>()
  const [attempt, setAttempt] = useState(0)
  const own = settled?.key === key ? settled : undefined
  const result = own?.error ? undefined : own?.result ?? cachedPreview(item)
  const error = own?.error ?? ''

  useEffect(() => {
    if (item.fileType === 'other') return
    let live = true
    const timer = setTimeout(() => {
      loadPreview(item).then(
        (next) => live && setSettled({ key, result: next }),
        (err) => live && setSettled({ key, error: errorText(err) }),
      )
    }, cachedPreview(item) ? 0 : SETTLE)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // key 已包含路径与文件版本，资料刷新换了对象也不必重读
  }, [key, attempt])

  const done = !!result || !!error || item.fileType === 'other'
  const nearby = neighbors.filter((i) => i && i.fileType !== 'other') as MediaItem[]
  const nearbyKey = nearby.map(previewKey).join('\n')
  useEffect(() => {
    // 预取失败不打扰，翻到时会重试并提示
    if (done) nearby.forEach((i) => void loadPreview(i).catch(() => {}))
  }, [done, nearbyKey])

  return {
    key, result, error,
    fail: (message: string) => {
      dropPreview(item)
      setSettled({ key, error: message })
    },
    retry: () => {
      setSettled(undefined)
      setAttempt((n) => n + 1)
    },
  }
}
