import { useCallback, useMemo } from 'react'
import { useToast } from '../components/Toast'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { MediaItem } from '../types'

type FileRef = Pick<MediaItem, 'fullPath'>

/** 打开、定位、复制路径；失败时统一提示。 */
export function useFileActions() {
  const notify = useToast()
  /** 执行操作并返回是否成功，失败时提示「what失败：原因」。 */
  const attempt = useCallback(async (what: string, run: () => Promise<unknown>) => {
    try {
      await run()
      return true
    } catch (err) {
      notify('error', `${what}失败：${errorText(err)}`)
      return false
    }
  }, [notify])
  return useMemo(() => ({
    attempt,
    openItem: (item: FileRef) => void attempt('打开文件', () => api.openFile(item.fullPath)),
    revealItem: (item: FileRef) => void attempt('定位文件', () => api.reveal(item.fullPath)),
    copyPath: async (item: FileRef) => {
      if (await attempt('复制路径', () => navigator.clipboard.writeText(item.fullPath))) notify('ok', '已复制完整路径')
    },
  }), [attempt, notify])
}
