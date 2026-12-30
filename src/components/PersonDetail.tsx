import { ArrowLeft, Clapperboard, ImageDown, ScanFace, SearchX, TriangleAlert, UserRoundMinus, UserRoundSearch, UserRoundX } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useEscape } from '../hooks/useEscape'
import { usePagedMedia } from '../hooks/usePagedMedia'
import { usePersonFaces } from '../hooks/usePersonFaces'
import { personLabel } from '../lib/faces'
import { api } from '../lib/ipc'
import { cx, fmt } from '../lib/utils'
import type { ExportFaceResult, FacePerson, LookupUnnamedPersonResult, MediaItem } from '../types'
import { FaceSamples } from './FaceSamples'
import { MediaGrid } from './MediaGrid'
import { NameLookup } from './NameLookup'
import { PersonProfileCard, type ProfileChange } from './PersonProfile'
import { RemovePersonDialog } from './RemovePersonDialog'
import { duplicateHint } from './RenamePersonDialog'
import { StarRating } from './StarRating'
import { FaceThumb } from './Thumb'
import { Button, EmptyState, Switch } from './ui'

interface PersonDetailProps {
  person: FacePerson
  persons: FacePerson[]
  roots: string[] | null
  dbPath: string
  /** 人物数据改动后递增，重新读取媒体与样本 */
  revision: number
  /** 有任务在运行，暂时不能联网换头像、移除人物或删除样本 */
  busy: boolean
  webReady: boolean
  /** 最近一次给这个人物查名字的结果 */
  lookup?: LookupUnnamedPersonResult
  onBack(): void
  onRate(person: FacePerson, rating: number): Promise<boolean>
  onFetchProfile(person: FacePerson): void
  onUpdateProfile(person: FacePerson, change: ProfileChange): Promise<boolean>
  /** 查候选演员名，结果由 lookup 传回 */
  onLookupName(person: FacePerson): void
  /** 导出头像并在资源管理器中选中；失败时已提示原因，返回 undefined */
  onExportFace(person: FacePerson): Promise<ExportFaceResult | undefined>
  onRename(person: FacePerson, name: string, sync: boolean): Promise<boolean>
  onSplit(faceIds: number[], newName: string): Promise<boolean>
  onDeleteSamples(person: FacePerson, faceIds: number[]): Promise<boolean>
  onRemove(person: FacePerson, ignoreDir: boolean): Promise<boolean>
  onSetCover(person: FacePerson, faceId: number): Promise<boolean>
  /** 打开联网备选头像弹窗 */
  onPickAvatar(person: FacePerson): void
  /** 打开手动抽帧弹窗；不指定视频时从第一部关联视频开始 */
  onExtractFaces(person: FacePerson, video?: MediaItem): void
  /** 到媒体库按人物名筛选作品 */
  onOpenInLibrary(name: string): void
  onOpenSettings(): void
}

type Tab = 'media' | 'faces'

export function PersonDetail({
  person, persons, roots, dbPath, revision, busy, webReady, lookup, onBack, onRate, onFetchProfile, onUpdateProfile, onLookupName, onExportFace, onRename, onSplit, onDeleteSamples, onRemove, onSetCover, onPickAvatar,
  onExtractFaces, onOpenInLibrary, onOpenSettings,
}: PersonDetailProps) {
  const { personId } = person
  const rootRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<Tab>('media')
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  const [asking, setAsking] = useState(false)
  const [removing, setRemoving] = useState(false)
  /** 保存名字时是否同步到媒体库，手动改名与采用候选名共用 */
  const [sync, setSync] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportedPath, setExportedPath] = useState<string>()

  const fetch = useCallback(
    (limit: number, offset: number) => api.personMedia({ personId, roots, limit, offset }),
    // revision 变化时需要重新读取
    [personId, roots, revision],
  )
  const media = usePagedMedia(fetch, dbPath)
  const samples = usePersonFaces(personId, revision)
  useEscape(rootRef, () => (tab === 'faces' && picked.size ? setPicked(new Set()) : onBack()))

  const remove = async (ignoreDir: boolean) => {
    setAsking(false)
    setRemoving(true)
    await onRemove(person, ignoreDir)
    setRemoving(false)
  }

  const exportFace = async () => {
    setExporting(true)
    setExportedPath((await onExportFace(person))?.exportedPath)
    setExporting(false)
  }

  const mediaCount = media.loading && !media.items.length ? person.fileCount : media.total
  const faceCount = samples.faces ? `${fmt(samples.faces.length)}${samples.more ? '+' : ''}` : fmt(person.faceCount)
  const tabs: Array<{ id: Tab; label: string; note?: string }> = [
    { id: 'media', label: `全部关联作品 (${fmt(mediaCount)})`, note: '（含人脸识别、演员名与曾用艺名）' },
    { id: 'faces', label: `人脸样本与拆分 (${faceCount})` },
  ]

  const mediaBody = () => {
    if (media.error && !media.items.length) {
      return (
        <EmptyState icon={TriangleAlert} title="读取关联媒体失败" text={media.error}>
          <Button variant="primary" onClick={() => void media.reload()}>重试</Button>
        </EmptyState>
      )
    }
    if (!media.items.length && !media.loading) {
      return <EmptyState icon={SearchX} title="没有关联媒体" text={roots ? '这个人物没有出现在当前目录范围内的文件里。' : '这个人物的文件已不在索引中。'} />
    }
    return (
      <MediaGrid label="全部关联作品" items={media.items} total={media.total} person={person} onReachEnd={media.loadMore}
        extraMenu={(item) => (item.fileType === 'video'
          ? [{ label: '从此视频手动抽帧提人脸', icon: ScanFace, divided: true, disabled: busy, run: () => onExtractFaces(person, item) }] : [])} />
    )
  }
  const facesBody = () => {
    if (samples.error) return <EmptyState icon={TriangleAlert} title="读取人脸样本失败" text={samples.error} />
    if (!samples.faces) return null
    if (!samples.faces.length && person.name && media.total > 0) {
      return (
        <EmptyState icon={ScanFace} title="还没有本地人脸样本"
          text={`「${person.name}」名下有 ${fmt(media.total)} 个关联作品，可以从其中的视频抽几帧，挑出本人的脸作为样本。`}>
          <Button onClick={onBack}>返回人物墙</Button>
          <Button variant="primary" icon={ScanFace} disabled={busy} onClick={() => onExtractFaces(person)}>从关联视频手动抽帧提人脸</Button>
        </EmptyState>
      )
    }
    if (!samples.faces.length) {
      return (
        <EmptyState icon={UserRoundX} title="这个人物已经没有人脸样本" text="可能已被清理，或在重新聚类时归到了别的人物。">
          <Button onClick={onBack}>返回人物墙</Button>
        </EmptyState>
      )
    }
    return <FaceSamples faces={samples.faces} more={samples.more} picked={picked} onPicked={setPicked} onLoadMore={samples.loadMore} onSplit={onSplit}
      onDelete={(faceIds) => onDeleteSamples(person, faceIds)} busy={busy || removing} named={!!person.name}
      coverFaceId={person.coverFaceId} onSetCover={(faceId) => onSetCover(person, faceId)} />
  }

  return (
    <div ref={rootRef} className="flex h-full flex-col">
      <section aria-label="人物资料" className="flex shrink-0 items-center gap-5 px-5 pb-4 pt-3.5">
        <FaceThumb path={person.coverThumbPath} retry={person} className="h-28 w-28 rounded-full shadow-card" />
        <div className="min-w-0 flex-1">
          {/* 与返回、改名等常用操作拉开距离，避免误点 */}
          <div className="flex items-center justify-between">
            <Button variant="ghost" icon={ArrowLeft} onClick={onBack} className="-ml-2 !h-7 !px-2 text-xs">返回人物墙</Button>
            <span title={busy ? '任务运行中，结束后再移除' : '从人脸库移除这个人物，不删除任何视频或图片'}>
              <Button variant="danger" icon={UserRoundMinus} disabled={busy || removing} onClick={() => setAsking(true)} className="!h-7 !px-2 text-xs">移除人物</Button>
            </span>
          </div>
          <NameEditor person={person} persons={persons} sync={sync} onSync={setSync} onSave={onRename}
            rating={<StarRating value={person.rating} label={`给 ${personLabel(person)} 评分`} onChange={(rating) => onRate(person, rating)} />}>
            {!person.name && (
              <>
                <Button variant="primary" icon={UserRoundSearch} disabled={busy} onClick={() => onLookupName(person)}
                  title={`按这个人物所在文件的演员资料、文件夹名与番号查候选演员名。${webReady ? '联网时仅发送番号' : '未配置搜索 Key，只用本地线索'}`}>联网查名字</Button>
                <Button icon={ImageDown} disabled={exporting || person.coverFaceId === null} onClick={() => void exportFace()}
                  className="!border-accent/50 font-medium !text-accent" title="导出这个人物的正脸头像并在资源管理器中选中，可自行拖到识图网站查询。不会打开网页，也不会自动上传">导出正脸头像</Button>
              </>
            )}
            <Button icon={ScanFace} disabled={busy} onClick={() => onExtractFaces(person)}
              title="从关联视频或本地视频里抽帧，手动挑选这个人物的人脸加入样本">手动抽帧提人脸</Button>
            {person.name && (
              <Button icon={Clapperboard} onClick={() => onOpenInLibrary(person.name)}
                title={`到媒体与剧情库查看演员含「${person.name}」的全部作品，包括合演`}>在媒体库查看</Button>
            )}
            {person.name && (
              <Button icon={ImageDown} disabled={busy || !webReady} onClick={() => onPickAvatar(person)}
                title={`为「${person.name}」挑选头像。支持 Serper / Tavily（优先 Serper，额度用尽自动切换 Tavily），默认仅发送演员名。`}>联网换头像</Button>
            )}
            {!webReady && (
              <span className="shrink-0 text-xs text-faint">
                {person.name ? '请配置 Serper 或 Tavily Key' : '未配搜索 Key，查名只用本地线索'}
                <button type="button" onClick={onOpenSettings} className="ml-1 text-accent hover:underline">去设置</button>
              </span>
            )}
          </NameEditor>
          {person.name
            ? <PersonProfileCard person={person} busy={busy} webReady={webReady} onFetch={() => onFetchProfile(person)} onUpdate={(change) => onUpdateProfile(person, change)} />
            : <NameLookup person={person} persons={persons} result={lookup} exportedPath={exportedPath} onPick={(name) => onRename(person, name, sync)} />}
        </div>
      </section>
      <div role="tablist" aria-label="人物内容" className="flex shrink-0 gap-1 border-b border-line px-4">
        {tabs.map(({ id, label, note }) => (
          <button key={id} type="button" role="tab" id={`person-tab-${id}`} aria-selected={tab === id} aria-controls="person-body" onClick={() => setTab(id)}
            className={cx('-mb-px h-9 border-b-2 px-3 text-sm tabular-nums transition-colors',
              tab === id ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg')}>
            {label}{note && <span className="text-xs font-normal text-faint">{note}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="person-body" aria-labelledby={`person-tab-${tab}`} className="min-h-0 flex-1">
        {tab === 'media' ? <div data-scroll-root className="h-full overflow-y-auto">{mediaBody()}</div> : facesBody()}
      </div>
      {asking && <RemovePersonDialog person={person} busy={busy} onClose={() => setAsking(false)} onConfirm={(ignoreDir) => void remove(ignoreDir)} />}
    </div>
  )
}

function NameEditor({ person, persons, sync, rating, onSync, onSave, children }: {
  person: FacePerson
  persons: FacePerson[]
  sync: boolean
  /** 名字下方的打分 */
  rating: ReactNode
  onSync(sync: boolean): void
  onSave: PersonDetailProps['onRename']
  /** 排在保存按钮后面的其它操作 */
  children?: ReactNode
}) {
  const [draft, setDraft] = useState(person.name)
  useEffect(() => setDraft(person.name), [person.name])
  const [saving, setSaving] = useState(false)
  const name = draft.trim()
  const dirty = name !== person.name
  // 没改名也可以单独同步：新扫描或合并进来的文件还没有人物字段
  const canSave = dirty || (sync && !!name)
  const save = async () => {
    if (!canSave || saving) return
    setSaving(true)
    await onSave(person, name, sync)
    setSaving(false)
  }
  const hint = dirty && duplicateHint(persons, person.personId, name)
  return (
    <>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <input value={draft} aria-label="人物姓名" placeholder={personLabel({ ...person, name: '' })} spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') void save()
            if (e.key === 'Escape') {
              setDraft(person.name)
              e.currentTarget.blur()
            }
          }}
          className="field -ml-2 h-10 !w-64 !border-transparent !bg-transparent !px-2 text-xl font-semibold hover:!bg-hover focus:!border-accent focus:!bg-panel" />
        <Switch label="同步到媒体库人物" checked={sync} onChange={onSync}
          title="把名字写入这些文件的人物字段；只填写空白或仍是旧名字的，已有的其他人物不会被覆盖" />
        <Button variant={dirty ? 'primary' : 'soft'} disabled={!canSave || saving} onClick={() => void save()}>
          {dirty ? (name ? '保存名字' : '恢复未命名') : '立即同步'}
        </Button>
        {children}
      </div>
      <div className="mt-1 flex items-center gap-3">
        <span className="-ml-0.5">{rating}</span>
        <p className={cx('min-w-0 text-xs', hint ? 'text-src-plot' : 'tabular-nums text-faint')}>
          {hint || `${fmt(person.fileCount)} 个文件 · ${fmt(person.faceCount)} 张人脸`}
        </p>
      </div>
    </>
  )
}
