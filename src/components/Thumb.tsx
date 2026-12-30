import { FileText, Film, Folder, ImageOff, Image as ImageIcon, UserRound } from 'lucide-react'
import { useMemo } from 'react'
import { useLazySrc } from '../hooks/useLazySrc'
import { kindOf } from '../lib/dedup'
import { planKind } from '../lib/intake'
import { faceThumbs, mediaThumbs } from '../lib/thumbs'
import { cx } from '../lib/utils'
import type { DedupFile, IntakePlanItem, MediaItem } from '../types'

interface ThumbProps {
  item: Pick<MediaItem, 'fullPath' | 'fileType'>
  /** 详情预览立即加载并完整显示，不裁切 */
  eager?: boolean
  className?: string
}

export function Thumb({ item, eager, className }: ThumbProps) {
  // 依赖整个 item：刷新列表后对象更新，失败过的缩略图会重试
  const { ref, src } = useLazySrc(mediaThumbs, item, item.fullPath, { eager })
  const Fallback = src === null ? ImageOff : item.fileType === 'video' ? Film : ImageIcon
  return (
    <div ref={ref} className={cx('relative overflow-hidden bg-hover', className)}>
      {src ? (
        <img src={src} alt="" draggable={false} className={cx('h-full w-full', eager ? 'object-contain' : 'object-cover')} />
      ) : (
        <div className={cx('flex h-full w-full items-center justify-center text-faint', src === undefined && 'shimmer')}>
          <Fallback size={20} strokeWidth={1.4} aria-hidden />
        </div>
      )}
    </div>
  )
}

/** 查重结果里的文件：文档与压缩包没有画面，只显示图标。 */
export function FileThumb({ file, className }: { file: DedupFile; className?: string }) {
  const fileType = kindOf(file.name)
  const item = useMemo(() => ({ fullPath: file.path, fileType }), [file.path, fileType])
  if (fileType !== 'other') return <Thumb item={item} className={className} />
  return (
    <div className={cx('flex items-center justify-center bg-hover text-faint', className)}>
      <FileText size={20} strokeWidth={1.4} aria-hidden />
    </div>
  )
}

/** 待入库的条目：文件夹与文档只显示图标。 */
export function PlanThumb({ plan, className }: { plan: IntakePlanItem; className?: string }) {
  const { sourcePath: fullPath, isDir } = plan
  const fileType = planKind(plan)
  // 保存勾选会换掉整份计划对象，按路径保持不变，失败过的缩略图才不会反复重试
  const item = useMemo(() => ({ fullPath, fileType }), [fullPath, fileType])
  if (fileType !== 'other') return <Thumb item={item} className={className} />
  const Icon = isDir ? Folder : FileText
  return (
    <div className={cx('flex items-center justify-center bg-hover text-faint', className)}>
      <Icon size={20} strokeWidth={1.4} aria-hidden />
    </div>
  )
}

/** 人脸头像：形状与尺寸由 className 决定。 */
export function FaceThumb({ path, retry, className }: { path: string; retry?: unknown; className?: string }) {
  const { ref, src } = useLazySrc(faceThumbs, path, path, { retry })
  return (
    <div ref={ref} className={cx('relative shrink-0 overflow-hidden bg-hover', className)}>
      {src ? (
        <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
      ) : (
        <div className={cx('flex h-full w-full items-center justify-center text-faint', src === undefined && 'shimmer')}>
          <UserRound className="h-2/5 w-2/5" strokeWidth={1.2} aria-hidden />
        </div>
      )}
    </div>
  )
}
