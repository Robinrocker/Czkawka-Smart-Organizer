import { useCallback, useEffect, useRef, useState } from 'react'
import { errorText } from '../lib/utils'
import type { MediaItem, SearchResult } from '../types'

const PAGE = 120

/** 分页读取媒体列表，忽略过期响应；fetch 或 source（数据库路径）变化时从头读取。 */
export function usePagedMedia(fetch: (limit: number, offset: number) => Promise<SearchResult>, source: string) {
  const [items, setItems] = useState<MediaItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const seq = useRef(0)
  const fetched = useRef(0)
  const exhausted = useRef(false)
  const pending = useRef(false)

  const fetchPage = useCallback(async (offset: number, limit: number) => {
    const id = ++seq.current
    pending.current = true
    setLoading(true)
    try {
      const page = await fetch(limit, offset)
      if (id !== seq.current) return
      fetched.current = offset + page.items.length
      exhausted.current = !page.items.length || fetched.current >= page.total
      setTotal(page.total)
      setError('')
      setItems((old) => {
        if (!offset) return page.items
        const seen = new Set(old.map((i) => i.contentKey))
        return [...old, ...page.items.filter((i) => !seen.has(i.contentKey))]
      })
    } catch (err) {
      if (id !== seq.current) return
      exhausted.current = true
      setError(errorText(err))
    } finally {
      if (id === seq.current) {
        pending.current = false
        setLoading(false)
      }
    }
  }, [fetch])

  useEffect(() => void fetchPage(0, PAGE), [fetchPage, source])

  /** 原地刷新：保留已加载的数量，滚动位置不跳。 */
  const reload = useCallback(() => fetchPage(0, Math.max(PAGE, fetched.current)), [fetchPage])
  const loadMore = useCallback(() => {
    if (!pending.current && !exhausted.current) void fetchPage(fetched.current, PAGE)
  }, [fetchPage])

  return { items, setItems, total, loading, error, setError, reload, loadMore }
}
