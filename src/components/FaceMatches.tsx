import { ArrowLeft, ImageUp, RefreshCw, UserRoundSearch } from 'lucide-react'
import { useMemo } from 'react'
import { MATCH_LIMIT } from '../lib/faces'
import { fmt } from '../lib/utils'
import type { FaceMatch } from '../types'
import { MediaGrid } from './MediaGrid'
import { Thumb } from './Thumb'
import { Button, EmptyState } from './ui'

export interface FaceSearch {
  imagePath: string
  /** 搜索时的目录范围 */
  roots: string[] | null
  matches: FaceMatch[]
}

interface FaceMatchesProps {
  search: FaceSearch
  /** 搜索之后目录范围改过，结果可能对不上 */
  outdated: boolean
  busy: boolean
  onBack(): void
  onPickAnother(): void
  onRepeat(): void
}

export function FaceMatches({ search, outdated, busy, onBack, onPickAnother, onRepeat }: FaceMatchesProps) {
  const { imagePath, matches } = search
  const items = useMemo(() => matches.map((m) => m.item), [matches])
  const byKey = useMemo(() => new Map(matches.map((m) => [m.item.contentKey, m])), [matches])
  const reference = useMemo(() => ({ fullPath: imagePath, fileType: 'image' as const }), [imagePath])
  const videos = items.filter((i) => i.fileType === 'video').length
  const summary = matches.length
    ? `找到 ${fmt(matches.length)} 个文件，其中图片 ${fmt(matches.length - videos)}、视频 ${fmt(videos)}，按相似度从高到低排列`
    : '没有找到相似的人脸'
  return (
    <div className="flex h-full flex-col">
      <section aria-label="以脸搜图" className="flex shrink-0 items-center gap-4 border-b border-line px-5 py-3">
        <Thumb item={reference} eager className="h-20 w-20 shrink-0 rounded-xl shadow-card" />
        <div className="min-w-0 flex-1">
          <Button variant="ghost" icon={ArrowLeft} onClick={onBack} className="-ml-2 !h-7 !px-2 text-xs">返回人物墙</Button>
          <h2 className="mt-0.5 truncate text-base font-semibold" title={imagePath}>参考照片：{imagePath.split(/[\\/]/).pop()}</h2>
          <p className="mt-0.5 text-xs tabular-nums text-muted">
            {summary}{matches.length >= MATCH_LIMIT && `（只显示最相似的 ${MATCH_LIMIT} 个）`}
          </p>
        </div>
        {outdated && <Button icon={RefreshCw} disabled={busy} onClick={onRepeat} title="目录范围已经改变">按新的范围重新搜索</Button>}
        <Button icon={ImageUp} disabled={busy} onClick={onPickAnother}>换一张照片</Button>
      </section>
      <div data-scroll-root className="min-h-0 flex-1 overflow-y-auto">
        {items.length ? <MediaGrid label="以脸搜图结果" items={items} matches={byKey} /> : (
          <EmptyState icon={UserRoundSearch} title="没有找到相似的人脸" text="换一张清晰的正脸照片试试。只能搜到已经扫描过人脸的文件。" />
        )}
      </div>
    </div>
  )
}
