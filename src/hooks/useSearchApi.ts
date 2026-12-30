import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { SearchApiStatus } from '../types'

export interface SearchApiState {
  status?: SearchApiStatus
  error: string
  /** 至少配好一个 Key，可以联网查番号 */
  ready: boolean
  refresh(): Promise<void>
}

/** 搜索 API 配置状态：设置页修改后，媒体库的联网选项随之更新。 */
export function useSearchApi(engineDir?: string): SearchApiState {
  const [status, setStatus] = useState<SearchApiStatus>()
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try {
      setStatus(await api.searchApiStatus())
      setError('')
    } catch (err) {
      setStatus(undefined)
      setError(errorText(err))
    }
  }, [])
  // 配置文件在引擎目录下，换目录后需要重新读取
  useEffect(() => void refresh(), [refresh, engineDir])
  return { status, error, ready: !!(status?.serperConfigured || status?.tavilyConfigured), refresh }
}
