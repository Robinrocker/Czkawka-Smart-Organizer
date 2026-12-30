import { useEffect, useRef, useState } from 'react'
import type { ThumbLoader } from '../lib/thumbs'

type Watch = (visible: boolean) => void
const watchers = new WeakMap<Element, Watch>()
const observers = new WeakMap<Element, IntersectionObserver>()

/** 同一滚动容器共用一个观察器；以容器为 root，预加载边距才会生效。 */
function observerFor(root: Element) {
  let io = observers.get(root)
  if (!io) {
    io = new IntersectionObserver(
      (entries) => entries.forEach((e) => watchers.get(e.target)?.(e.isIntersecting)),
      { root, rootMargin: '240px 0px' },
    )
    observers.set(root, io)
  }
  return io
}

interface LazyOptions {
  /** 不等滚动到附近，立即加载 */
  eager?: boolean
  /** 这个值变化时，失败过的会重试 */
  retry?: unknown
}

/** 滚动到附近才加载的图片地址；undefined 为加载中，null 为失败。key 为空串表示没有图片。 */
export function useLazySrc<T>(loader: ThumbLoader<T>, item: T, key: string, { eager, retry }: LazyOptions = {}) {
  const ref = useRef<HTMLDivElement>(null)
  const [result, setResult] = useState<{ key: string; src: string | null }>()
  const src = !key ? null : loader.cached(item) ?? (result?.key === key ? result.src : undefined)

  useEffect(() => {
    if (!key) return
    const el = ref.current!
    let cancel = () => {}
    const load = () => {
      cancel = loader.request(item, (next) => setResult({ key, src: next }))
    }
    const root = el.closest('[data-scroll-root]')
    if (eager || !root) {
      load()
      return () => cancel()
    }
    const io = observerFor(root)
    watchers.set(el, (visible) => {
      cancel()
      if (visible) load()
    })
    io.observe(el)
    return () => {
      io.unobserve(el)
      watchers.delete(el)
      cancel()
    }
  }, [loader, item, key, eager, retry])

  return { ref, src }
}
