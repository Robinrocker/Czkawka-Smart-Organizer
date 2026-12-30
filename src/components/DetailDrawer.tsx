import { Captions, Copy, ExternalLink, Eye, FileSearch, FileX2, FolderOpen, Lock, Pencil, Plus, Save, ScanFace, TextCursorInput, X } from 'lucide-react'
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PersonNames } from '../hooks/usePersonNames'
import { useSubtitleStatus, type SubtitleCheck } from '../hooks/useSubtitleStatus'
import { webHint } from '../lib/identify'
import { draftOf, metaChanges, needsLocalPlot, yearInvalid, type MetaDraft, type MetaField } from '../lib/metadata'
import { foldName } from '../lib/names'
import { groupBySource, PLOT_SOURCES, sourceMeta } from '../lib/sources'
import { calcShootingAge, cx, fmtDuration, fmtResolution, fmtSize, fmtTime, splitTags, uniqueActors } from '../lib/utils'
import type { MediaItem, MediaMetadataUpdate } from '../types'
import { MosaicBadge, SubtitleBadge } from './AttributeBadges'
import { CompilationBadge } from './CompilationBadge'
import { MetaForm } from './MetaForm'
import { StarRating } from './StarRating'
import { TagChip } from './TagChip'
import { Thumb } from './Thumb'
import { Button } from './ui'

interface DetailDrawerProps {
  item: MediaItem
  taskRunning: boolean
  /** 刚才打开或定位时发现文件已不在磁盘上 */
  missing: boolean
  onRemoveMissing(item: MediaItem): void
  /** 没保存的编辑内容，键为 contentKey；切换文件后回来接着编辑 */
  drafts: Map<string, MetaDraft>
  /** 人脸库里有对应人物的名字，只给这些演员显示「看人物」；有出生年份的附上拍摄时年龄 */
  people: PersonNames
  /** 字幕任务结束后递增，重新检查当前视频 */
  subtitleRevision: number
  /** 按顶栏「字幕」的方式处理这一部；overwrite 时替换已有字幕 */
  onSubtitle(item: MediaItem, overwrite: boolean): void
  /** 反查时允许联网，与顶栏「反查识别」共用 */
  identifyWeb: boolean
  /** 配好了搜索 Key，或开着免 Key 的 AVScan */
  identifyReady: boolean
  useAvscan: boolean
  onIdentifyWeb(value: boolean): void
  onIdentify(item: MediaItem): void
  onOpenSettings(): void
  onClose(): void
  onPreview(item: MediaItem): void
  /** 抽帧看画面，修改文件名与番号 */
  onRename(item: MediaItem): void
  /** 返回是否成功；失败时已提示原因 */
  onUpdateMeta(item: MediaItem, change: Omit<MediaMetadataUpdate, 'contentKey'>): Promise<boolean>
  /** 返回是否成功；失败时已提示原因 */
  onRate(item: MediaItem, rating: number): Promise<boolean>
  /** 编辑框已收起，焦点需要有个去处 */
  onEditEnd(): void
  onOpen(item: MediaItem): void
  onReveal(item: MediaItem): void
  onCopyPath(item: MediaItem): void
  onAddTags(item: MediaItem, tags: string[]): void
  onRemoveTag(item: MediaItem, tag: string): void
  onFilterTag(tag: string): void
  onSearch(text: string): void
  onActor(name: string): void
  onOpenPerson(name: string): void
  onVlm(item: MediaItem): void
  /** 生成剧情；已有剧情时强制重新生成 */
  onEnrich(item: MediaItem): void
}

export function DetailDrawer(p: DetailDrawerProps) {
  return (
    <aside aria-label="文件详情" className="glass slide-in flex w-[320px] shrink-0 flex-col border-l border-line"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        // 只收起详情，不取消选中
        e.preventDefault()
        p.onClose()
      }}>
      <Detail key={p.item.contentKey} {...p} />
    </aside>
  )
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line px-4 py-3">
      <div className="mb-1.5 flex h-5 items-center justify-between">
        <h3 className="text-xs font-medium text-muted">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

/** 外挂字幕：已有时低调提示，没有时给出醒目的生成入口。 */
function SubtitleRow({ check, disabled, onRun }: { check: SubtitleCheck | undefined; disabled: boolean; onRun(overwrite: boolean): void }) {
  const has = check?.status?.hasExternal
  const names = check?.status?.subtitlePaths.map((path) => path.split(/[\\/]/).pop())
  return (
    <div role="group" aria-label="字幕" className="mt-2 flex h-7 items-center gap-2 text-xs">
      {has ? (
        <>
          <span title={names?.join('\n')} className="inline-flex h-6 items-center gap-1 rounded-md bg-ok/[0.14] px-2 font-medium text-ok"><Captions size={13} aria-hidden />已有字幕</span>
          <button type="button" disabled={disabled} onClick={() => onRun(true)} title="按顶栏「字幕」选定的方式重新获取或生成，会覆盖已有外挂字幕"
            className="text-accent hover:underline disabled:opacity-45">重生成</button>
        </>
      ) : check ? (
        <>
          <span title={check.error} className="shrink-0 text-faint">{check.error ? '字幕检测失败' : '无外挂字幕'}</span>
          <Button icon={Captions} disabled={disabled} onClick={() => onRun(false)} title="按顶栏「字幕」选定的方式处理这一部，字幕保存在视频旁边"
            className="!h-7 !border-accent/50 !px-2.5 text-xs font-medium !text-accent">获取 / 生成字幕</Button>
        </>
      ) : <span className="text-faint">正在检查字幕…</span>}
    </div>
  )
}

function Detail({ item, taskRunning, drafts, people: known, ...p }: DetailDrawerProps) {
  const [draft, setDraft] = useState('')
  const [meta, setMeta] = useState(() => drafts.get(item.contentKey))
  const [metaFocus, setMetaFocus] = useState<MetaField>()
  const [saving, setSaving] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const changes = meta && metaChanges(meta)
  const changed = !!changes && Object.keys(changes).length > 0
  const invalid = !!meta && yearInvalid(meta)
  const video = item.fileType === 'video'
  const subtitles = useSubtitleStatus(video && !p.missing ? item.fullPath : undefined, p.subtitleRevision)
  // 以磁盘实查为准：刚生成的外挂字幕立即显示，索引里的外挂字幕已不在时不再显示
  const external = subtitles?.status?.hasExternal
  const subtitleKind = external ? 'external' : external === false && item.subtitleStatus === 'external' ? '' : item.subtitleStatus
  const startEdit = (field: MetaField) => {
    setMeta(draftOf(item))
    setMetaFocus(field)
  }
  const changeMeta = (next: MetaDraft) => {
    setMeta(next)
    if (Object.keys(metaChanges(next)).length) drafts.set(item.contentKey, next)
    else drafts.delete(item.contentKey)
  }
  const endEdit = () => {
    drafts.delete(item.contentKey)
    setMeta(undefined)
    // 保存期间可能已切到别的文件或输入框，不抢走那边的焦点
    const active = document.activeElement
    if (root.current && (active === document.body || root.current.contains(active))) p.onEditEnd()
  }
  const saveMeta = async () => {
    if (!changes || saving || invalid) return
    if (!changed) return endEdit()
    setSaving(true)
    if (await p.onUpdateMeta(item, changes)) endEdit()
    setSaving(false)
  }
  const unlock = async () => {
    setSaving(true)
    await p.onUpdateMeta(item, { manualLocked: false })
    setSaving(false)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (!meta || e.key !== 'Escape') return
    // 编辑时 Esc 只取消编辑，不收起详情；输入法选词时的 Esc 归输入法
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    e.preventDefault()
    if (!saving) endEdit()
  }
  const groups = groupBySource(item)
  const submit = () => {
    const tags = splitTags(draft)
    if (tags.length) p.onAddTags(item, tags)
    setDraft('')
  }
  const people = uniqueActors(item.actor)
  const plotSource = item.plotSummary ? PLOT_SOURCES[item.plotSource ?? ''] : undefined
  const localPlot = needsLocalPlot(item)
  const info = [
    ['发行年份', item.releaseYear ? `${item.releaseYear}年` : ''],
    ['大小', fmtSize(item.size)], ['时长', fmtDuration(item.duration)], ['分辨率', fmtResolution(item)], ['修改时间', fmtTime(item.mtime)],
  ].filter(([, value]) => value)
  const badge = 'inline-flex h-6 items-center rounded-md border border-line px-2 text-xs hover:bg-hover'
  const linkButton = (label: string, onClick: () => void, title?: string) => (
    <button type="button" disabled={taskRunning} title={title} onClick={onClick} className="text-xs text-accent hover:underline disabled:opacity-45">{label}</button>
  )

  const editButton = (field: MetaField, label: string) => (
    <button type="button" aria-label={`编辑${label}`} title={`编辑${label}`} onClick={() => startEdit(field)}
      className="rounded p-1 text-faint hover:bg-hover hover:text-fg"><Pencil size={12} aria-hidden /></button>
  )

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative p-3 pb-0">
          <button type="button" onDoubleClick={() => p.onOpen(item)} title="双击打开" className="block w-full overflow-hidden rounded-xl">
            <Thumb item={item} eager className="aspect-[4/3] w-full" />
          </button>
          <Button variant="ghost" icon={X} aria-label="收起详情" title="收起详情（Esc）" onClick={p.onClose}
            className="absolute right-4 top-4 !h-7 !w-7 bg-black/50 !text-white hover:!bg-black/70" />
          <button type="button" onClick={() => p.onPreview(item)}
            className="absolute bottom-1.5 right-4 flex h-7 items-center gap-1.5 rounded-lg bg-black/55 px-2.5 text-xs text-white hover:bg-black/75">
            <Eye size={13} aria-hidden />快速预览 (Space)
          </button>
        </div>
        <div className="px-4 pb-3 pt-3">
          <h2 className="selectable break-words text-base font-semibold">{item.title || item.name}{item.isCompilation && <CompilationBadge className="ml-1.5 align-[2px]" />}</h2>
          <div className="mt-1 flex items-center gap-2">
            <span className="-ml-0.5"><StarRating value={item.rating ?? 0} label="影片评分" onChange={(rating) => p.onRate(item, rating)} /></span>
            <span className="text-xs tabular-nums text-faint">{item.rating ? `${item.rating} 星` : '未评分'}</span>
            {video && (
              <span role="group" aria-label="码制与字幕状态" className="ml-auto flex items-center gap-1 empty:hidden">
                <MosaicBadge status={item.mosaicStatus} />
                <SubtitleBadge kind={subtitleKind} />
              </span>
            )}
          </div>
          {item.isCompilation && people.length > 1 && (
            <p className="mt-2 text-xs font-medium text-violet-700 dark:text-violet-300">多人合集 · {people.length} 位演员</p>
          )}
          {(item.code || people.length > 0 || !meta) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {item.code && <button type="button" title="搜索此编号" onClick={() => p.onSearch(item.code)} className={cx(badge, 'font-mono text-accent')}>{item.code}</button>}
              {people.map((name) => {
                const age = calcShootingAge(item.releaseYear, known.birthYears.get(foldName(name)))
                const label = <>{name}{age && <span title="按发行年份与出生年份推算，约数" className="whitespace-pre tabular-nums text-muted"> · 拍时 {age} 岁</span>}</>
                if (!known.names.has(name)) return <button key={name} type="button" title="只看此人物" onClick={() => p.onActor(name)} className={badge}>{label}</button>
                // 一位演员一个胶囊，左边筛选、右边看人物，人多时也不会看错
                return (
                  <span key={name} className="inline-flex h-6 items-center rounded-md border border-line text-xs">
                    <button type="button" title="只看此人物" onClick={() => p.onActor(name)} className="h-full rounded-l-md pl-2 pr-1.5 hover:bg-hover">{label}</button>
                    <button type="button" aria-label={`看人物 ${name}`} title={`看人物：打开「${name}」的人物详情`} onClick={() => p.onOpenPerson(name)}
                      className="flex h-full items-center rounded-r-md border-l border-line px-1 text-faint hover:bg-hover hover:text-fg"><ScanFace size={14} aria-hidden /></button>
                  </span>
                )
              })}
              {!meta && (people.length > 0 ? editButton('actor', '演员') : (
                <button type="button" onClick={() => startEdit('actor')} className={cx(badge, 'gap-1 border-dashed text-faint hover:text-fg')}>
                  <Plus size={12} aria-hidden />添加演员
                </button>
              ))}
            </div>
          )}
          {(item.manualLocked || !meta) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {item.manualLocked && (
                <button type="button" disabled={saving} onClick={() => void unlock()} title="点击解锁，之后 AI 任务可以更新演员、剧情与画面描述"
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-ok/[0.14] px-2 text-xs font-medium text-ok hover:bg-ok/[0.22] disabled:opacity-45">
                  <Lock size={12} aria-hidden />已人工锁定 · AI 不覆盖
                </button>
              )}
              {!meta && (
                <>
                  <Button icon={Pencil} onClick={() => startEdit('actor')} className="!h-7 !px-2.5 text-xs">编辑信息</Button>
                  <Button icon={TextCursorInput} onClick={() => p.onRename(item)} className="!h-7 !px-2.5 text-xs"
                    title={item.fileType === 'video' ? '抽帧看画面，修改文件名与番号' : '修改文件名与番号'}>{item.fileType === 'video' ? '抽帧 / 改名' : '重命名'}</Button>
                </>
              )}
            </div>
          )}
          {video && !p.missing && !meta && <SubtitleRow check={subtitles} disabled={taskRunning} onRun={(overwrite) => p.onSubtitle(item, overwrite)} />}
          <div className="mt-2 flex items-start gap-1">
            <p className="selectable min-w-0 flex-1 break-all text-xs text-muted">{item.fullPath}</p>
            <button type="button" aria-label="复制路径" title="复制路径" onClick={() => p.onCopyPath(item)} className="rounded p-1 text-faint hover:bg-hover hover:text-fg">
              <Copy size={13} />
            </button>
          </div>
          {p.missing && (
            <div role="status" className="mt-2 rounded-xl border border-danger/40 bg-danger/[0.08] px-3 py-2">
              <p className="text-xs text-danger">磁盘上找不到这个文件，可能已移动、改名或删除。</p>
              <Button variant="danger" icon={FileX2} onClick={() => p.onRemoveMissing(item)} className="mt-1.5 !h-7 bg-danger/10 !px-2.5 text-xs">从索引移除失效项</Button>
            </div>
          )}
          {info.length > 0 && (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              {info.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-faint">{label}</dt>
                  <dd className="selectable tabular-nums text-muted">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        {meta ? (
          <MetaForm draft={meta} video={video} focus={metaFocus} saving={saving} onChange={changeMeta} onSave={() => void saveMeta()} />
        ) : (
          <>
            <Section title="标签">
              {groups.map(({ source, tags }) => (
                <div key={source} className="mb-2.5">
                  <p className="mb-1 flex items-center gap-1.5 text-2xs text-faint">
                    <span className={cx('h-1.5 w-1.5 rounded-full', sourceMeta(source).dot)} />{sourceMeta(source).label}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {tags.map((tag) => (
                      <TagChip key={tag} tag={tag} source={source} onClick={() => p.onFilterTag(tag)}
                        onRemove={source === 'manual' ? () => p.onRemoveTag(item, tag) : undefined} />
                    ))}
                  </div>
                </div>
              ))}
              <div className="relative">
                <Plus size={13} className="pointer-events-none absolute left-2.5 top-[9px] text-faint" aria-hidden />
                <input value={draft} aria-label="添加手动标签" placeholder="输入标签后回车，可用逗号分隔" spellCheck={false}
                  onChange={(e) => setDraft(e.target.value)}
                  // 输入法选词时的回车不提交
                  onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && submit()}
                  className="field h-[30px] pl-7 text-xs" />
              </div>
            </Section>
            <Section title="剧情简介"
              action={<span className="flex items-center gap-1.5">
                {plotSource && <span className={cx('rounded px-1.5 text-2xs', plotSource.chip)}>{plotSource.label}</span>}
                {item.fileType === 'video' && (item.plotSummary
                  ? !item.manualLocked && linkButton('重新生成', () => p.onEnrich(item), `${localPlot ? '用本地音画' : '按「查番号生成剧情」的联网与本地设置'}重新生成，会替换当前剧情`)
                  : localPlot ? linkButton('本地音画生成', () => p.onEnrich(item), '抽取画面与字幕、语音对白，由本地模型生成剧情与 Tag，不联网')
                    : linkButton('查番号生成', () => p.onEnrich(item)))}
                {editButton('plotSummary', '剧情简介')}
              </span>}>
              <p className={cx('whitespace-pre-line leading-[1.7]', item.plotSummary ? 'selectable' : 'text-xs text-faint')}>
                {item.plotSummary || (item.webStatus === 'not_found' ? '已联网查过，暂无网络资料' : '暂无剧情简介')}
              </p>
            </Section>
            <Section title="画面描述" action={<span className="flex items-center gap-1.5">
              {item.fileType !== 'other' && linkButton(item.caption ? '重新识别' : 'Chat4B 识别', () => p.onVlm(item))}{editButton('caption', '画面描述')}
            </span>}>
              <p className={cx('whitespace-pre-line leading-[1.7]', item.caption ? 'selectable' : 'text-xs text-faint')}>{item.caption || '暂无画面描述'}</p>
            </Section>
          </>
        )}
      </div>
      {meta ? (
        <div className="flex gap-2 border-t border-line p-3">
          <Button disabled={saving} onClick={endEdit} className="flex-1">取消 (Esc)</Button>
          <Button variant="primary" icon={Save} disabled={saving || !changed || invalid} onClick={() => void saveMeta()} className="flex-[1.4]">
            {saving ? '正在保存…' : '保存 (Ctrl+Enter)'}
          </Button>
        </div>
      ) : (
        <>
          {item.fileType === 'video' && (
            <div className="flex items-center gap-2.5 border-t border-line px-3 pt-3">
              <Button icon={FileSearch} disabled={taskRunning} onClick={() => p.onIdentify(item)} className="flex-1"
                title="无番号视频会先自动用人脸库现场认人确定演员，再看画面文字与联网反查候选；采纳后才写入">反查这是什么</Button>
              {p.identifyReady ? (
                <label title={webHint(p.useAvscan)} className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
                  <input type="checkbox" checked={p.identifyWeb} onChange={(e) => p.onIdentifyWeb(e.target.checked)} className="accent-accent" />允许联网
                </label>
              ) : (
                <span title="还没有配置搜索 API Key，只用本地资料分析" className="shrink-0 text-2xs text-faint">
                  未配搜索 Key
                  <button type="button" onClick={p.onOpenSettings} className="ml-1 text-accent hover:underline">去设置</button>
                </span>
              )}
            </div>
          )}
          {item.fileType === 'video' && !item.code && (
            <p className="px-3 pt-1.5 text-2xs text-faint">{p.identifyWeb && p.useAvscan ? '无番号：先用 AVScan 多帧搜番，没有可信命中再认人、看画面文字' : '无番号：先用人脸库现场认人，再看画面文字与联网候选'}</p>
          )}
          <div className={cx('flex gap-2 p-3', item.fileType !== 'video' && 'border-t border-line')}>
            <Button variant="primary" icon={ExternalLink} onClick={() => p.onOpen(item)} className="flex-1">{item.fileType === 'video' ? '打开播放' : '打开查看'}</Button>
            <Button icon={FolderOpen} onClick={() => p.onReveal(item)} className="flex-1">定位文件</Button>
          </div>
        </>
      )}
    </div>
  )
}
