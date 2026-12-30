import { Copy, ExternalLink, Eye, FolderOpen } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useFileActions } from '../hooks/useFileActions'
import { useSpaceKey } from '../hooks/useSpaceKey'
import { arrowStep } from '../lib/utils'
import type { FaceMatch, FacePerson, MediaItem } from '../types'
import { ContextMenu, type MenuEntry } from './ContextMenu'
import { MediaCard, type ItemHandlers } from './MediaViews'
import { QuickLookModal } from './QuickLookModal'

/** 打开、定位与复制路径，人脸样本与媒体卡片共用。 */
export const fileMenu = (
  item: Pick<MediaItem, 'fullPath'>,
  { openItem, revealItem, copyPath }: ReturnType<typeof useFileActions>,
  openLabel = '打开',
): MenuEntry[] => [
  { label: openLabel, icon: ExternalLink, run: () => openItem(item) },
  { label: '在资源管理器中定位', icon: FolderOpen, run: () => revealItem(item) },
  { label: '复制完整路径', icon: Copy, run: () => void copyPath(item) },
]

interface MediaGridProps {
  label: string
  items: MediaItem[]
  /** 总数，缺省即 items 的数量 */
  total?: number
  /** 以脸搜图的命中信息，键为 contentKey */
  matches?: ReadonlyMap<string, FaceMatch>
  /** 某个人物的作品：卡片上写明发行年份与拍摄时年龄 */
  person?: Pick<FacePerson, 'birthYear'>
  /** 右键菜单里追加的操作，排在分隔线后面 */
  extraMenu?(item: MediaItem): MenuEntry[]
  onReachEnd?(): void
}

/** 只浏览、不批量操作的媒体网格：双击打开，空格预览，右键定位，方向键移动。 */
export function MediaGrid({ label, items, total = items.length, matches, person, extraMenu, onReachEnd }: MediaGridProps) {
  const actions = useFileActions()
  const { openItem, revealItem } = actions
  const [focusKey, setFocusKey] = useState<string>()
  const [menu, setMenu] = useState<{ x: number; y: number; item: MediaItem }>()
  const [look, setLook] = useState<MediaItem>()
  const gridRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)

  const pick = useCallback<ItemHandlers['onPick']>((key) => setFocusKey(key), [])
  const showMenu = useCallback<ItemHandlers['onMenu']>((item, x, y) => {
    setFocusKey(item.contentKey)
    setMenu({ item, x, y })
  }, [])
  const closeMenu = useCallback(() => setMenu(undefined), [])

  // 列表变长后重建观察器，未填满时会继续加载
  useEffect(() => {
    if (!onReachEnd) return
    const end = endRef.current!
    const io = new IntersectionObserver((e) => e[0].isIntersecting && onReachEnd(), {
      root: end.closest('[data-scroll-root]'),
      rootMargin: '600px 0px',
    })
    io.observe(end)
    return () => io.disconnect()
  }, [items.length, onReachEnd])

  const moveTo = ({ contentKey }: MediaItem) => {
    setFocusKey(contentKey)
    gridRef.current!.querySelector(`[data-key="${CSS.escape(contentKey)}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  const focused = items.find((i) => i.contentKey === focusKey)
  useSpaceKey(gridRef, focused && (() => setLook(focused)))

  const onKeyDown = (e: KeyboardEvent) => {
    const at = items.findIndex((i) => i.contentKey === focusKey)
    if (e.key === 'Enter' && at >= 0) return openItem(items[at])
    const step = arrowStep(e.key, gridRef.current)
    if (!step || !items.length) return
    e.preventDefault()
    moveTo(items[at < 0 ? 0 : Math.min(items.length - 1, Math.max(0, at + step))])
  }

  return (
    <>
      <div ref={gridRef} role="listbox" aria-label={label} tabIndex={0} onKeyDown={onKeyDown}
        className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-1 p-2.5 outline-none">
        {items.map((item) => (
          <MediaCard key={item.contentKey} item={item} single match={matches?.get(item.contentKey)} person={person}
            selected={item.contentKey === focusKey} focused={item.contentKey === focusKey}
            onPick={pick} onOpen={openItem} onReveal={revealItem} onMenu={showMenu} />
        ))}
      </div>
      <div ref={endRef} className="h-px" />
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={closeMenu}
          entries={[
            { label: '快速预览 (Space)', icon: Eye, run: () => setLook(menu.item) },
            ...fileMenu(menu.item, actions, menu.item.fileType === 'video' ? '打开播放' : '打开查看'),
            ...(extraMenu?.(menu.item) ?? []),
          ]} />
      )}
      {look && (
        <QuickLookModal items={items} total={total} item={look} returnFocus={gridRef} onLoadMore={onReachEnd}
          onChange={(next) => {
            setLook(next)
            moveTo(next)
          }}
          onOpen={openItem} onReveal={revealItem} onClose={() => setLook(undefined)} />
      )}
    </>
  )
}
