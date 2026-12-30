import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { Facets, Sort } from '../lib/filters'
import type { ActorStat, AppConfig, LibraryStats, MediaItem, SearchParams, TagStat } from '../types'
import { usePagedMedia } from './usePagedMedia'
import { useRoots } from './useRoots'

export interface Filters extends Facets {
  query: string
  matchAll: boolean
  sort: Sort
}

/** 媒体库数据：检索（分页、忽略过期响应）、标签统计与总数。 */
export function useLibrary(config: AppConfig, filters: Filters) {
  const [tags, setTags] = useState<TagStat[]>([])
  const [actors, setActors] = useState<ActorStat[]>([])
  const [actorsError, setActorsError] = useState('')
  const [stats, setStats] = useState<LibraryStats>()
  const roots = useRoots(config)

  /** 当前筛选对应的检索条件（不含分页），「全部筛选结果」任务直接交给后端使用。 */
  const params = useMemo<SearchParams>(() => {
    const { include, exclude, matchAll, sort, ...rest } = filters
    return { ...rest, roots, includeTags: include, excludeTags: exclude, matchAllTags: matchAll, sortBy: sort.by, sortDir: sort.dir }
  }, [roots, filters])

  const fetch = useCallback((limit: number, offset: number) => api.search({ ...params, limit, offset }), [params])
  // 数据库路径变化同样需要重新读取
  const { items, setItems, total, loading, error, setError, reload: reloadItems, loadMore } = usePagedMedia(fetch, config.dbPath)

  const metaSeq = useRef(0)
  const loadMeta = useCallback(async () => {
    const id = ++metaSeq.current
    const [s, t, a] = await Promise.allSettled([api.stats(roots), api.tags(roots), api.actors(roots)])
    if (id !== metaSeq.current) return
    if (s.status === 'fulfilled') setStats(s.value)
    else setError(errorText(s.reason))
    if (t.status === 'fulfilled') setTags(t.value)
    if (a.status === 'fulfilled') setActors(a.value)
    setActorsError(a.status === 'rejected' ? errorText(a.reason) : '')
  }, [roots, setError])
  useEffect(() => void loadMeta(), [loadMeta, config.dbPath])

  const reload = useCallback(() => Promise.all([reloadItems(), loadMeta()]), [reloadItems, loadMeta])
  const patch = useCallback((keys: Set<string>, fn: (item: MediaItem) => MediaItem) => {
    setItems((list) => list.map((i) => (keys.has(i.contentKey) ? fn(i) : i)))
  }, [setItems])

  return { params, items, total, tags, actors, actorsError, stats, loading, error, reload, loadMeta, loadMore, patch }
}
