import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '../components/Toast'
import { api } from '../lib/ipc'
import { errorText, fmt } from '../lib/utils'
import type { MediaItem } from '../types'

/** 文件已不在磁盘上的报错。打开文件时后端不区分原因，只说「请选择有效的媒体文件」；误判也无妨，移除前后端会再核对一次。 */
const isMissingError = (text: string, { fileType }: MediaItem) =>
  /不存在|not found|cannot find|找不到指定/i.test(text) || (fileType !== 'other' && text.includes('请选择有效的媒体文件'))

/** 打开与定位文件，发现文件不在磁盘上时询问是否移除索引记录；以及按范围批量清理。onRemoved 的参数为空表示批量清理。 */
export function useMissing(dbPath: string, onRemoved: (item?: MediaItem) => Promise<unknown>) {
  const notify = useToast()
  /** 打开或定位失败过的路径 */
  const [paths, setPaths] = useState<ReadonlySet<string>>(new Set())
  const [asking, setAsking] = useState<MediaItem>()
  const [purgeAsking, setPurgeAsking] = useState(false)
  const [purging, setPurging] = useState(false)
  const removed = useRef(onRemoved)
  removed.current = onRemoved
  useEffect(() => setPaths(new Set()), [dbPath])

  const mark = useCallback((path: string, on: boolean) => setPaths((old) => {
    if (old.has(path) === on) return old
    const next = new Set(old)
    if (on) next.add(path)
    else next.delete(path)
    return next
  }), [])
  const access = useCallback(async (item: MediaItem, what: string, run: (path: string) => Promise<void>) => {
    try {
      await run(item.fullPath)
      mark(item.fullPath, false)
    } catch (err) {
      const text = errorText(err)
      if (!isMissingError(text, item)) return notify('error', `${what}失败：${text}`)
      mark(item.fullPath, true)
      setAsking(item)
    }
  }, [mark, notify])
  const openItem = useCallback((item: MediaItem) => void access(item, '打开文件', api.openFile), [access])
  const revealItem = useCallback((item: MediaItem) => void access(item, '定位文件', api.reveal), [access])

  const remove = async (item: MediaItem) => {
    try {
      const { changed } = await api.removeMissingMediaItem(item.contentKey, item.fullPath)
      notify(changed ? 'ok' : 'info', changed ? `已从索引移除失效记录：${item.name}` : '索引里已经没有这条记录')
    } catch (err) {
      return notify('error', `移除失效项失败：${errorText(err)}`)
    } finally {
      // 没移除掉多半是文件其实还在，标记不再可信
      mark(item.fullPath, false)
      setAsking(undefined)
    }
    await removed.current(item)
  }
  /** 逐个核对磁盘，目录大时较慢，在后台进行 */
  const purge = async (roots: string[]) => {
    setPurgeAsking(false)
    setPurging(true)
    try {
      const { changed } = await api.purgeMissingMediaItems(roots)
      notify(changed ? 'ok' : 'info', changed ? `已清理 ${fmt(changed)} 条失效记录，磁盘文件未改动；未连接的磁盘不在清理之列` : '没有发现失效条目（未连接的磁盘不在检查之列）')
      if (changed) {
        setPaths(new Set())
        await removed.current()
      }
    } catch (err) {
      notify('error', `清理失效条目失败：${errorText(err)}`)
    } finally {
      setPurging(false)
    }
  }
  const askPurge = () => setPurgeAsking(true)
  /** 改名后这个路径上确实有文件，之前的失效标记作废 */
  const found = (path: string) => mark(path, false)
  const close = () => {
    setAsking(undefined)
    setPurgeAsking(false)
  }

  return { paths, asking, purgeAsking, purging, openItem, revealItem, ask: setAsking, askPurge, found, close, remove, purge }
}
