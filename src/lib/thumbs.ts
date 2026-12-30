import type { MediaItem } from '../types'
import { api } from './ipc'

type Waiter = (src: string | null) => void
interface Job<T> {
  item: T
  waiters: Set<Waiter>
  started: boolean
}

export interface ThumbLoader<T> {
  cached(item: T): string | undefined
  /** 请求缩略图；返回取消函数，尚未开始且无人等待的请求会直接撤销。 */
  request(item: T, done: Waiter): () => void
  /** 路径没变而图片换了：丢弃已读到的，正在读取的也不再写入缓存 */
  clear(): void
}

const CONCURRENCY = 6
const CACHE_LIMIT = 800

function createLoader<T>(keyOf: (item: T) => string, load: (item: T) => Promise<string | null>): ThumbLoader<T> {
  const cache = new Map<string, string>()
  const jobs = new Map<string, Job<T>>()
  let active = 0

  function pump() {
    while (active < CONCURRENCY) {
      // 后进先出：快速滚动时先处理眼前的
      const next = [...jobs.values()].reverse().find((j) => !j.started)
      if (!next) return
      next.started = true
      active++
      void load(next.item)
        .catch(() => null)
        .then((src) => {
          active--
          const key = keyOf(next.item)
          const current = jobs.get(key) === next
          if (current) jobs.delete(key)
          // 失败不缓存，刷新后会重试
          if (src && current) {
            cache.set(key, src)
            if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
          }
          next.waiters.forEach((w) => w(src))
          pump()
        })
    }
  }

  return {
    cached: (item) => cache.get(keyOf(item)),
    request(item, done) {
      const key = keyOf(item)
      const hit = cache.get(key)
      if (hit) {
        done(hit)
        return () => {}
      }
      let job = jobs.get(key)
      if (!job) jobs.set(key, (job = { item, waiters: new Set(), started: false }))
      job.waiters.add(done)
      pump()
      return () => {
        job.waiters.delete(done)
        if (!job.waiters.size && !job.started) jobs.delete(key)
      }
    },
    clear() {
      cache.clear()
      for (const [key, job] of jobs) if (job.started) jobs.delete(key)
    },
  }
}

export const mediaThumbs = createLoader<Pick<MediaItem, 'fullPath' | 'fileType'>>((i) => i.fullPath, (i) => api.thumbnail(i))
export const faceThumbs = createLoader<string>((path) => path, (path) => api.faceThumbnail(path))
