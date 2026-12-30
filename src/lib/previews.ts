import type { MediaItem, MediaPreviewResult } from '../types'
import { api } from './ipc'

type PreviewItem = Pick<MediaItem, 'fullPath' | 'fileType' | 'mtime' | 'size'>

/** 单张预览可达数百 KB，只留最近看过的与相邻几项 */
const KEEP = 12
const ready = new Map<string, MediaPreviewResult>()
const pending = new Map<string, Promise<MediaPreviewResult>>()

/** 文件内容变化后重新读取 */
export const previewKey = ({ fullPath, mtime, size }: PreviewItem) => `${fullPath}|${mtime ?? ''}|${size ?? ''}`

export const cachedPreview = (item: PreviewItem) => ready.get(previewKey(item))

/** 读取高清图或视频九宫格；同一文件只发一次请求，失败不缓存。 */
export function loadPreview(item: PreviewItem): Promise<MediaPreviewResult> {
  const key = previewKey(item)
  const hit = ready.get(key)
  if (hit) {
    // 移到末尾，最近用过的最后淘汰
    ready.delete(key)
    ready.set(key, hit)
    return Promise.resolve(hit)
  }
  let job = pending.get(key)
  if (!job) {
    job = api.mediaPreview(item.fullPath, item.fileType).then((result) => {
      if (!result.dataUrl) throw new Error('没有得到可显示的预览图')
      ready.set(key, result)
      if (ready.size > KEEP) ready.delete(ready.keys().next().value!)
      return result
    }).finally(() => pending.delete(key))
    pending.set(key, job)
  }
  return job
}

/** 解码失败的预览图不再沿用。 */
export const dropPreview = (item: PreviewItem) => void ready.delete(previewKey(item))
