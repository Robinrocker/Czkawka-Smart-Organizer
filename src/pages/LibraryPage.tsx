import {
  BookOpenText, Copy, DatabaseZap, ExternalLink, Eye, FileX2, FolderOpen, ScanEye, SearchX, TagIcon, TagsIcon, TextCursorInput, TriangleAlert, UserRoundPen,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ActionBar } from '../components/ActionBar'
import { ActorPanel } from '../components/ActorPanel'
import { AssignActorDialog } from '../components/AssignActorDialog'
import { ContextMenu, type MenuEntry } from '../components/ContextMenu'
import { DetailDrawer } from '../components/DetailDrawer'
import { FilterBar, type ViewMode } from '../components/FilterBar'
import { IdentifyDialog } from '../components/IdentifyDialog'
import { ListHeader, MediaCard, MediaRow, type ItemHandlers } from '../components/MediaViews'
import { PurgeMissingDialog, RemoveMissingDialog } from '../components/MissingDialogs'
import { QuickLookModal } from '../components/QuickLookModal'
import { RenameMediaModal, type MediaRename } from '../components/RenameMediaModal'
import { SelectAllBanner } from '../components/SelectAllBanner'
import { SelectionBar } from '../components/SelectionBar'
import { SidePanel, type PanelTab } from '../components/SidePanel'
import { AddTagDialog, RemoveTagDialog } from '../components/TagDialog'
import { TagPanel } from '../components/TagPanel'
import type { TaskContext, TaskOptions } from '../components/TaskButton'
import { useToast } from '../components/Toast'
import { Button, EmptyState } from '../components/ui'
import { outcomeToast, type AiTaskState } from '../hooks/useAiTask'
import { useDebounced } from '../hooks/useDebounced'
import { useFileActions } from '../hooks/useFileActions'
import { useFindKey } from '../hooks/useFindKey'
import { useIdentify } from '../hooks/useIdentify'
import { useLibrary, type Filters } from '../hooks/useLibrary'
import { useMissing } from '../hooks/useMissing'
import { usePersonNames } from '../hooks/usePersonNames'
import { usePref } from '../hooks/usePref'
import type { SearchApiState } from '../hooks/useSearchApi'
import { useSpaceKey } from '../hooks/useSpaceKey'
import { GAPS, NO_FACETS, nextSort, sameFacets, type Facets, type GapPreset, type Sort } from '../lib/filters'
import { api } from '../lib/ipc'
import { needsLocalPlot, type MetaDraft } from '../lib/metadata'
import { withManualTags, withoutManualTags } from '../lib/sources'
import { NO_SUBTITLE_SOURCE, SUBTITLE_PREFS, subtitleOptions } from '../lib/subtitles'
import { arrowStep, cx, detectCompilation, errorText, fmt, modalOpen } from '../lib/utils'
import type { AiTask, AppConfig, BatchAssignActorRequest, MediaItem, MediaMetadataUpdate, TagTaskKind, TaskScope } from '../types'

/** 改动演员或标签后，合集徽章跟着更新 */
const withCompilation = (item: MediaItem): MediaItem => ({ ...item, isCompilation: detectCompilation(item) })

/** assign：标记选中的文件；assignFolder：同一个弹窗，默认按目录 */
type DialogMode = 'add' | 'remove' | 'assign' | 'assignFolder'

/** 从收起状态展开详情前稍等片刻：网格会重排，立即展开会让双击的第二下落到别的卡片上。 */
const DRAWER_DELAY = 320

interface LibraryPageProps {
  config: AppConfig
  ai: AiTaskState
  searchApi: SearchApiState
  /** 其它页面改动了媒体资料（如同步人物名）时递增，触发原地刷新 */
  revision: number
  /** 当前正显示这一页；隐藏时不弹出模态框 */
  active: boolean
  onSave(config: AppConfig): Promise<boolean>
  onOpenSettings(): void
  /** 人物页要求按此人筛选，处理后由 onActorShown 清掉 */
  actorToShow?: string
  onActorShown(): void
  onOpenPerson(name: string): void
  /** 演员字段或索引条目有改动，人物页需要重新读取 */
  onFacesChange(): void
}

export function LibraryPage({
  config, ai, searchApi, revision, active, onSave, onOpenSettings, actorToShow, onActorShown, onOpenPerson, onFacesChange,
}: LibraryPageProps) {
  const notify = useToast()
  const taskRunning = !!ai.running

  // ---- 筛选
  const [query, setQuery] = useState('')
  const [facets, setFacets] = useState<Facets>(NO_FACETS)
  const [matchAll, setMatchAll] = usePref('matchAll', true)
  const [sort, setSort] = usePref<Sort>('sort', { by: 'path', dir: 'asc' })
  // 清空立即生效：跳转与预设会同时改筛选，不能拿旧搜索词多查一次
  const debounced = useDebounced(query.trim(), 220)
  const settledQuery = query.trim() && debounced
  const filters = useMemo<Filters>(
    () => ({ ...facets, query: settledQuery, matchAll, sort }),
    [facets, settledQuery, matchAll, sort],
  )
  const lib = useLibrary(config, filters)
  const { items, loadMore } = lib
  const people = usePersonNames(config.dbPath, revision, active)

  // ---- 视图
  const [view, setView] = usePref<ViewMode>('view', 'grid')
  const [cardSize, setCardSize] = usePref('cardSize', 176)
  const [tagsOpen, setTagsOpen] = usePref('tagsOpen', true)
  const [panelTab, setPanelTab] = usePref<PanelTab>('panelTab', 'tags')
  const [detailOpen, setDetailOpen] = usePref('detailOpen', true)
  const [menu, setMenu] = useState<{ x: number; y: number; item: MediaItem }>()
  const [dialog, setDialog] = useState<{ mode: DialogMode; items: MediaItem[] }>()
  const searchRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)

  // ---- 选中
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  // page：刚点过「全选当前」；matched：已扩展到全部筛选结果，任务直接交筛选条件给后端
  const [selectMode, setSelectMode] = useState<'manual' | 'page' | 'matched'>('manual')
  const allMatched = selectMode === 'matched'
  const [focusKey, setFocusKey] = useState<string>()
  const anchor = useRef<string>(undefined)
  const latest = useRef({ items, picked, allMatched, params: lib.params, loading: lib.loading })
  latest.current = { items, picked, allMatched, params: lib.params, loading: lib.loading }

  // 选中项以当前列表为准，被筛掉的不会留在批量操作里
  const selection = useMemo(() => (allMatched ? items : items.filter((i) => picked.has(i.contentKey))), [items, picked, allMatched])
  const videos = useMemo(() => selection.filter((i) => i.fileType === 'video'), [selection])
  const focused = items.find((i) => i.contentKey === focusKey)
  const selectedCount = allMatched ? lib.total : selection.length
  const hasVideos = allMatched ? facets.fileType !== 'image' : videos.length > 0

  // ---- 详情：没有选中文件时不占位置；× 只收起这一次，再点选文件会重新展开
  const [detailHidden, setDetailHidden] = useState(false)
  const [detailReady, setDetailReady] = useState(false)
  const wantDetail = detailOpen && !detailHidden && !!focused && (allMatched || picked.has(focused.contentKey))
  useEffect(() => {
    if (!wantDetail) return setDetailReady(false)
    const id = setTimeout(() => setDetailReady(true), DRAWER_DELAY)
    return () => clearTimeout(id)
  }, [wantDetail])
  const showDetail = wantDetail && detailReady
  // 展开会让网格重排，把当前文件留在视野内
  useLayoutEffect(() => {
    if (showDetail) listRef.current?.querySelector('[data-focused]')?.scrollIntoView({ block: 'nearest' })
  }, [showDetail])

  const clearSelection = useCallback(() => {
    setPicked(new Set())
    setSelectMode('manual')
    setFocusKey(undefined)
    anchor.current = undefined
  }, [])
  const selectAll = () => {
    if (!items.length) return
    setPicked(new Set(items.map((i) => i.contentKey)))
    setSelectMode('page')
  }
  // 点按钮后把焦点交还列表，Esc 与方向键才能接着用
  const focusList = () => scrollRef.current?.focus({ preventScroll: true })
  // 按内容比较：切换主题也会换一个 config 对象
  const rootsKey = JSON.stringify(config.roots)
  useEffect(() => {
    clearSelection()
    scrollRef.current?.scrollTo({ top: 0 })
  }, [filters, rootsKey, clearSelection])

  const pick = useCallback<ItemHandlers['onPick']>((key, { toggle, range }) => {
    const { items: list } = latest.current
    // 在「全部筛选结果」里改动单项，退回到已加载的部分再增减
    const current = latest.current.allMatched ? new Set(list.map((i) => i.contentKey)) : latest.current.picked
    setSelectMode('manual')
    setDetailHidden(false)
    const from = range ? list.findIndex((i) => i.contentKey === anchor.current) : -1
    if (from >= 0) {
      const to = list.findIndex((i) => i.contentKey === key)
      const span = list.slice(Math.min(from, to), Math.max(from, to) + 1).map((i) => i.contentKey)
      setPicked(new Set(toggle ? [...current, ...span] : span))
    } else {
      anchor.current = key
      if (toggle) {
        const next = new Set(current)
        if (!next.delete(key)) next.add(key)
        setPicked(next)
      } else setPicked(new Set([key]))
    }
    setFocusKey(key)
  }, [])

  // ---- 快速预览：没有正在看的文件时（如全选后）从第一个选中项开始
  const [look, setLook] = useState<MediaItem>()
  const current = focused && (allMatched || picked.has(focused.contentKey)) ? focused : selection[0] ?? focused
  useSpaceKey(scrollRef, current && (() => setLook(current)))
  const reveal = ({ contentKey }: MediaItem) =>
    listRef.current?.querySelector(`[data-key="${CSS.escape(contentKey)}"]`)?.scrollIntoView({ block: 'nearest' })
  const browse = (item: MediaItem) => {
    setLook(item)
    // 多选是留给批量操作的，翻看时不改动
    if (selectedCount > 1) return
    pick(item.contentKey, { toggle: false, range: false })
    reveal(item)
  }

  // ---- 触底加载：列表变长后重建观察器，未填满时会继续加载
  useEffect(() => {
    const io = new IntersectionObserver((e) => e[0].isIntersecting && loadMore(), {
      root: scrollRef.current,
      rootMargin: '600px 0px',
    })
    if (sentinelRef.current) io.observe(sentinelRef.current)
    return () => io.disconnect()
  }, [items.length, view, loadMore])

  // ---- 文件操作
  const { attempt, copyPath } = useFileActions()
  /** 演员或条目变动后，媒体库、左侧面板、统计与人物页一起刷新 */
  const refreshAll = async () => {
    onFacesChange()
    await reloadRef.current()
  }
  const missing = useMissing(config.dbPath, (item) => {
    // 正在预览的就是这个文件时一并关掉
    setLook((now) => (now?.contentKey === item?.contentKey ? undefined : now))
    return refreshAll()
  })
  const { openItem, revealItem } = missing
  const showMenu = useCallback<ItemHandlers['onMenu']>((item, x, y) => {
    if (!latest.current.allMatched && !latest.current.picked.has(item.contentKey)) pick(item.contentKey, { toggle: false, range: false })
    setMenu({ x, y, item })
  }, [pick])
  const closeMenu = useCallback(() => setMenu(undefined), [])

  // 手动标签与演员按文件写入，「全部筛选结果」需要先取回完整列表
  const [preparing, setPreparing] = useState(false)
  const openBatchDialog = async (mode: DialogMode) => {
    if (!allMatched) return setDialog({ mode, items: selection })
    const { params } = lib
    setPreparing(true)
    await attempt('读取全部筛选结果', async () => {
      const { items: all } = await api.search(params)
      // 等待期间筛选或选择变了，就不再继续
      if (latest.current.allMatched && latest.current.params === params) setDialog({ mode, items: all })
    })
    setPreparing(false)
  }

  // ---- 手动标签：写库成功后就地更新，列表不跳动
  const editTags = async (targets: MediaItem[], tags: string[], mode: 'add' | 'remove') => {
    const keys = targets.map((i) => i.contentKey)
    const adding = mode === 'add'
    await attempt(adding ? '添加标签' : '移除标签', async () => {
      const { changed } = await (adding ? api.addTags(keys, tags) : api.removeTags(keys, tags))
      lib.patch(new Set(keys), (i) => withCompilation(adding ? withManualTags(i, tags) : withoutManualTags(i, tags)))
      void lib.loadMeta()
      if (!changed) notify('info', adding ? '这些标签已经存在' : '没有可移除的手动标签')
      else if (targets.length > 1) notify('ok', `已${adding ? '添加' : '移除'} ${tags.join('、')}，涉及 ${fmt(targets.length)} 个文件`)
    })
  }

  /** 返回是否成功；失败时弹窗保留，改一改就能重试 */
  const assignActor = async (req: BatchAssignActorRequest) => {
    const ok = await attempt('标记演员', async () => {
      const { changed } = await api.batchAssignActor(req)
      notify(changed ? 'ok' : 'info', changed ? `已将 ${fmt(changed)} 个文件标记到「${req.actor}」` : `这些文件已经标记为「${req.actor}」，没有需要改动的`)
    })
    if (!ok) return
    setDialog(undefined)
    await refreshAll()
  }

  // ---- 演员、发行年份、剧情与画面描述：编辑到一半切换文件，回来后接着编辑
  const drafts = useMemo(() => new Map<string, MetaDraft>(), [config.dbPath])
  const updateMeta = ({ contentKey }: MediaItem, change: Omit<MediaMetadataUpdate, 'contentKey'>) => {
    const manualLocked = change.manualLocked ?? true
    return attempt(manualLocked ? '保存信息' : '解锁', async () => {
      const { changed } = await api.updateMetadata({ contentKey, ...change })
      if (!changed) {
        void lib.reload()
        throw new Error('索引中没有发生改动，已重新读取这个列表')
      }
      lib.patch(new Set([contentKey]), (i) => withCompilation({
        ...i, ...change, manualLocked,
        // 与后端一致：改写剧情后来源变为人工，清空则没有来源
        ...(change.plotSummary !== undefined && { plotSource: change.plotSummary ? 'manual' : null }),
      }))
      void lib.loadMeta()
      // 人物页的作品按发行年份推算拍摄年龄，也显示无码徽章
      if (change.releaseYear !== undefined || change.mosaicStatus !== undefined) onFacesChange()
      notify('ok', manualLocked ? '已保存并人工锁定，AI 不会覆盖' : '已解锁，AI 可以更新这个文件的资料')
    })
  }

  // ---- 改名与番号
  const [renaming, setRenaming] = useState<MediaItem>()
  /** 依次改名、写入番号、锁定。每成功一步就更新列表、详情与弹窗，后面的步骤失败时可以接着重试；失败时抛出。 */
  const renameMedia = async (item: MediaItem, { newStem, renameCompanions, code }: MediaRename) => {
    const { contentKey } = item
    const done: string[] = []
    const apply = (change: Partial<MediaItem>) => {
      setRenaming((now) => now && { ...now, ...change })
      lib.patch(new Set([contentKey]), (i) => withCompilation({ ...i, ...change }))
    }
    if (newStem !== undefined) {
      const { newPath, newName, renamedCompanions } = await api.renameMediaFile({ contentKey, path: item.fullPath, newStem, renameCompanions })
      apply({ fullPath: newPath, name: newName })
      missing.found(newPath)
      identify.moved(contentKey, newPath, newName)
      onFacesChange()
      done.push(`已改名为「${newName}」${renamedCompanions.length ? `，同步重命名 ${fmt(renamedCompanions.length)} 个伴随文件` : ''}`)
    }
    try {
      if (code && code !== item.code) {
        await api.applyIdentity({ contentKey, code })
        apply({ code })
        done.push(`番号 ${code} 已写入`)
      }
      if (code && !item.manualLocked) {
        await api.updateMetadata({ contentKey, manualLocked: true })
        apply({ manualLocked: true })
        done.push('已人工锁定')
      }
    } catch (err) {
      throw new Error(`${done.length ? `${done.join('；')}。但后续` : ''}写入番号或锁定失败：${errorText(err)}`)
    } finally {
      void lib.loadMeta()
      // 改名前就在读取的列表带着旧路径，重新读一次
      if (latest.current.loading) void reloadRef.current()
    }
    notify('ok', done.join('；'))
  }

  /** 就地更新，不重新排序或筛掉，点错了还能马上改回来 */
  const rate = ({ contentKey }: MediaItem, rating: number) => attempt('保存评分', async () => {
    const { changed } = await api.setMediaRating(contentKey, rating)
    if (!changed) {
      void lib.reload()
      throw new Error('索引中没有发生改动，已重新读取这个列表')
    }
    lib.patch(new Set([contentKey]), (i) => ({ ...i, rating }))
  })

  // ---- AI 任务
  // 任务可能跑很久，期间筛选条件会变；完成时用最新的刷新函数
  const reloadRef = useRef(lib.reload)
  reloadRef.current = lib.reload
  const seenRevision = useRef(revision)
  useEffect(() => {
    if (seenRevision.current === revision) return
    seenRevision.current = revision
    void reloadRef.current()
  }, [revision])
  const runTask = async (task: AiTask) => {
    notify(...outcomeToast(await ai.run(task)))
    await reloadRef.current()
  }
  // 联网开关由用户明确选择；没选过时，配好 Key 就默认开启
  const [webChoice, setWebChoice] = usePref<boolean | null>('allowWeb', null)
  const allowWeb = searchApi.ready && (webChoice ?? true)
  const [localFallback, setLocalFallback] = usePref('plotLocalFallback', false)
  // 反查会发送演员名与关键词，默认不联网
  const [identifyChoice, setIdentifyWeb] = usePref('identifyWeb', false)
  // AVScan 以帧搜番不需要搜索 Key，开着它就可以联网反查
  const [useAvscan, setUseAvscan] = usePref('useAvscan', true)
  const identifyReady = searchApi.ready || useAvscan
  const identifyWeb = identifyReady && identifyChoice
  // 单部与批量共用；覆盖已有字幕不记，每次重新勾选
  const [subtitlePrefs, setSubtitlePrefs] = usePref('subtitle', SUBTITLE_PREFS)
  const [subtitleRevision, setSubtitleRevision] = useState(0)
  /** 字幕写在视频旁边，索引里的字幕状态同时更新 */
  const runSubtitles = async (task: AiTask) => {
    const result = await ai.run(task)
    const [tone, text] = outcomeToast(result)
    const made = (result.webFound ?? 0) + (result.generated ?? 0) > 0
    // 后端在部分乃至全部视频失败时仍算任务完成
    notify(tone === 'ok' && result.failed ? (made ? 'info' : 'error') : tone, text)
    // 取消或中途失败时，已写好的字幕同样保留
    setSubtitleRevision((n) => n + 1)
    onFacesChange()
    await reloadRef.current()
  }
  const identify = useIdentify(ai, config.dbPath, active, () => void reloadRef.current())
  /** 后端在部分视频失败时仍算任务完成；取消或中途失败时，已补上的年份同样保留 */
  const runBackfillYears = async (task: AiTask) => {
    const result = await ai.run(task)
    const [tone, text] = outcomeToast(result)
    notify(tone === 'ok' && result.failed ? (result.updated ? 'info' : 'error') : tone, text)
    // 人物页的作品按发行年份推算拍摄年龄
    onFacesChange()
    await reloadRef.current()
  }
  /** 部分失败或中途取消时，已写入的状态同样保留 */
  const runScanAttributes = async (task: AiTask) => {
    const result = await ai.run(task)
    const [tone, text] = outcomeToast(result)
    notify(tone === 'ok' && result.failed ? (result.failed === result.total ? 'error' : 'info') : tone, text)
    setSubtitleRevision((n) => n + 1)
    onFacesChange()
    await reloadRef.current()
  }
  const startTask = (kind: TagTaskKind | 'backfill_release_years' | 'scan_video_attributes', scope: TaskScope, options: TaskOptions = {}, targets = selection) => {
    const plot = kind === 'enrich_plot'
    const identifying = kind === 'media_identify'
    const subtitling = kind === 'subtitle_generate'
    const backfilling = kind === 'backfill_release_years'
    const scanning = kind === 'scan_video_attributes'
    const videoOnly = plot || identifying || subtitling || backfilling || scanning
    const task: AiTask = {
      kind, scope, ...options,
      ...(plot && { allowWeb: options.allowWeb ?? allowWeb, localFallback: options.localFallback ?? localFallback }),
      ...(identifying && { allowWeb: options.allowWeb ?? identifyWeb, useAvscan: options.useAvscan ?? useAvscan }),
    }
    if (scope === 'matched') task.searchParams = videoOnly ? { ...lib.params, fileType: 'video' } : lib.params
    else if (scope === 'roots') task.roots = lib.params.roots
    else {
      task.paths = targets.filter((i) => (videoOnly ? i.fileType === 'video' : i.fileType !== 'other')).map((i) => i.fullPath)
      if (!task.paths.length) return
    }
    void (identifying ? identify.run(task) : subtitling ? runSubtitles(task) : backfilling ? runBackfillYears(task) : scanning ? runScanAttributes(task) : runTask(task))
  }
  const subtitleOne = (item: MediaItem, overwrite: boolean) => {
    const options = subtitleOptions(subtitlePrefs, searchApi.ready)
    if (!options) return notify('info', `${NO_SUBTITLE_SOURCE}（在顶栏「字幕」里设置）`)
    startTask('subtitle_generate', 'selected', { ...options, overwrite }, [item])
  }
  /** 无番号或已确认查无资料的只能靠本地音画，不受共享偏好影响；其余按顶栏的联网与本地偏好。 */
  const enrichOne = (item: MediaItem) => startTask('enrich_plot', 'selected', {
    ...(needsLocalPlot(item) && { allowWeb: false, localFallback: true }),
    ...(item.plotSummary && { force: true }),
  }, [item])
  const clearAutoTags = () => attempt('清理自动标签', async () => {
    const { changed } = await api.clearAutoTags(lib.params.roots ?? null)
    notify(changed ? 'ok' : 'info', changed ? `已清理 ${fmt(changed)} 条自动标签` : '当前范围内没有自动标签')
    await reloadRef.current()
  })
  /** 后端只接受目录范围，空数组表示全库；不涉及选中项与筛选条件。 */
  const normalizeTags = () => runTask({ kind: 'normalize_tags', scope: 'roots', roots: config.roots })
  /** 对当前选中（或全部筛选结果）执行。 */
  const runOnSelection = (kind: TagTaskKind) => startTask(kind, allMatched ? 'matched' : 'selected')

  // ---- 标签筛选
  const patchFacets = (part: Partial<Facets>) => setFacets((f) => {
    const next = { ...f, ...part }
    // 互相矛盾的条件只保留后设置的那个，避免莫名其妙的空结果
    if (part.include?.length && next.tagStatus === 'untagged') next.tagStatus = 'all'
    if (part.tagStatus === 'untagged') next.include = []
    if (part.actor && next.actorStatus === 'no_actor') next.actorStatus = 'all'
    if (part.actorStatus === 'no_actor') next.actor = null
    // 「暂无网络资料」只针对视频
    if (part.plotStatus === 'web_not_found' && next.fileType === 'image') next.fileType = 'all'
    if (part.fileType === 'image' && next.plotStatus === 'web_not_found') next.plotStatus = 'all'
    // 字幕与有码 / 无码同样只针对视频
    if ([part.subtitleStatus, part.mosaicStatus].some((s) => s && s !== 'all') && next.fileType === 'image') next.fileType = 'all'
    if (part.fileType === 'image') Object.assign(next, { subtitleStatus: 'all', mosaicStatus: 'all' })
    return next
  })
  const without = (list: string[], tag: string) => list.filter((t) => t !== tag)
  const removeFilter = (tag: string) =>
    patchFacets({ include: without(facets.include, tag), exclude: without(facets.exclude, tag) })
  const includeTag = (tag: string) =>
    patchFacets({ include: [...without(facets.include, tag), tag], exclude: without(facets.exclude, tag) })
  const toggleInclude = (tag: string) => (facets.include.includes(tag) ? removeFilter(tag) : includeTag(tag))
  const toggleExclude = (tag: string) =>
    facets.exclude.includes(tag)
      ? removeFilter(tag)
      : patchFacets({ include: without(facets.include, tag), exclude: [...facets.exclude, tag] })
  const filterByActor = (name: string) => {
    // 人物栏可能把多人合写成一条；没有同名条目时退回搜索
    if (!lib.actors.some((a) => a.actor === name)) return setQuery(name)
    setPanelTab('actors')
    patchFacets({ actor: name })
  }
  useEffect(() => {
    if (!actorToShow) return
    setQuery('')
    setFacets({ ...NO_FACETS, actor: actorToShow })
    setPanelTab('actors')
    onActorShown()
  }, [actorToShow])
  const clearFilters = () => {
    setQuery('')
    setFacets(NO_FACETS)
  }
  const activeGap = query.trim() ? undefined : Object.values(GAPS).find((g) => sameFacets(facets, g.facets))?.id
  /** 缺口预设从全新的筛选开始，结果数才与统计一致；再点一次取消。 */
  const applyGap = (gap: GapPreset) => {
    setQuery('')
    setFacets(gap.id === activeGap ? NO_FACETS : gap.facets)
  }
  const filtered = !!settledQuery || !sameFacets(facets, NO_FACETS)

  // ---- 键盘
  useFindKey(searchRef)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // 浮层、菜单与详情会先处理自己的 Esc；输入框和对话框里的不算
      if (e.key === 'Escape' && !e.defaultPrevented && searchRef.current?.offsetParent && !modalOpen()
        && !(e.target as Element).closest?.('input:not([type=range]), textarea, select, dialog')) clearSelection()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [clearSelection])

  const onListKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      return selectAll()
    }
    if (e.key === 'Enter' && focused) return openItem(focused)
    const step = arrowStep(e.key, view === 'grid' ? listRef.current : null)
    if (!step || !items.length) return
    e.preventDefault()
    const at = items.findIndex((i) => i.contentKey === focusKey)
    const next = items[at < 0 ? 0 : Math.min(items.length - 1, Math.max(0, at + step))]
    pick(next.contentKey, { toggle: false, range: e.shiftKey })
    reveal(next)
  }

  const menuEntries = (item: MediaItem): MenuEntry[] => {
    const many = selectedCount > 1 ? `（${fmt(selectedCount)} 项）` : ''
    return [
      { label: item.fileType === 'video' ? '打开播放' : '打开查看', icon: ExternalLink, run: () => openItem(item) },
      { label: '快速预览 (Space)', icon: Eye, run: () => setLook(item) },
      { label: '在资源管理器中定位', icon: FolderOpen, run: () => revealItem(item) },
      { label: '复制完整路径', icon: Copy, run: () => void copyPath(item) },
      { label: item.fileType === 'video' ? '抽帧 / 改名与番号…' : '重命名 / 改番号…', icon: TextCursorInput, run: () => setRenaming(item) },
      { label: `添加手动 Tag…${many}`, icon: TagIcon, divided: true, disabled: preparing, run: () => void openBatchDialog('add') },
      { label: `移除手动 Tag…${many}`, icon: TagsIcon, disabled: preparing, run: () => void openBatchDialog('remove') },
      { label: `标记演员…${many}`, icon: UserRoundPen, disabled: preparing, run: () => void openBatchDialog('assign') },
      { label: `Chat4B 精打标${many}`, icon: ScanEye, divided: true, disabled: taskRunning, run: () => runOnSelection('vlm_tag') },
      { label: `查番号生成剧情${localFallback ? '（含本地音画）' : ''}${many}`, icon: BookOpenText, disabled: taskRunning || !hasVideos, run: () => runOnSelection('enrich_plot') },
      // 只针对右键点中的这一个；文件仍在时后端会拒绝
      { label: '从索引移除失效项…', icon: FileX2, divided: true, run: () => missing.ask(item) },
    ]
  }

  const Item = view === 'grid' ? MediaCard : MediaRow
  const body = () => {
    if (lib.stats && !lib.stats.dbExists) {
      return (
        <EmptyState icon={DatabaseZap} title="还没有连接语义索引" text={`找不到数据库：${lib.stats.dbPath || '尚未设置路径'}`}>
          <Button variant="primary" onClick={onOpenSettings}>前往设置</Button>
        </EmptyState>
      )
    }
    if (lib.error && !items.length) {
      return (
        <EmptyState icon={TriangleAlert} title="读取媒体库失败" text={lib.error}>
          <Button variant="primary" onClick={() => void lib.reload()}>重试</Button>
          <Button onClick={onOpenSettings}>检查设置</Button>
        </EmptyState>
      )
    }
    if (!items.length && !lib.loading) {
      return filtered ? (
        <EmptyState icon={SearchX} title="没有符合条件的文件" text={facets.actor && !lib.actors.some((a) => a.actor === facets.actor)
          ? `当前范围内没有文件的演员字段包含「${facets.actor}」。如果是人脸库里的人物，可先在人物详情里点「立即同步」。` : '换个关键词，或减少标签筛选。'}>
          <Button onClick={clearFilters}>清空全部筛选</Button>
        </EmptyState>
      ) : config.roots.length ? (
        <EmptyState icon={SearchX} title="所选文件夹里没有已索引的媒体" text="换个文件夹，或先对它们完成语义分析。">
          <Button onClick={() => void onSave({ ...config, roots: [] })}>切回全库</Button>
        </EmptyState>
      ) : <EmptyState icon={DatabaseZap} title="索引里还没有媒体" text="先完成语义分析建立索引。" />
    }
    return null
  }
  const placeholder = body()
  const taskContext: TaskContext = {
    params: lib.params,
    selected: selection.length,
    selectedVideos: videos.length,
    allMatched,
    filtered,
    scopeLabel: config.roots.length ? `${config.roots.length} 个目录` : '全库',
    allowWeb,
    webReady: searchApi.ready,
    onAllowWeb: setWebChoice,
    localFallback,
    onLocalFallback: setLocalFallback,
    identifyWeb,
    onIdentifyWeb: setIdentifyWeb,
    useAvscan,
    onUseAvscan: setUseAvscan,
    subtitle: subtitlePrefs,
    onSubtitle: setSubtitlePrefs,
    onOpenSettings,
    onRun: startTask,
    onClearAuto: () => void clearAutoTags(),
    onNormalizeTags: () => void normalizeTags(),
    onBackfillYears: (scope, web) => startTask('backfill_release_years', scope, { allowWeb: web }),
    onScanAttributes: (scope, options) => startTask('scan_video_attributes', scope, options),
  }

  return (
    <div className="flex h-full flex-col">
      <ActionBar
        config={config}
        stats={lib.stats}
        ai={ai}
        task={taskContext}
        refreshing={lib.loading}
        activeGap={activeGap}
        identified={identify.result?.items.length ?? 0}
        onShowIdentified={identify.show}
        onSaveConfig={onSave}
        onGap={applyGap}
        onAssignFolder={() => void openBatchDialog('assignFolder')}
        purging={missing.purging}
        onPurge={missing.askPurge}
        onRefresh={() => void lib.reload()}
        onCancel={() => void attempt('取消任务', ai.cancel)}
      />
      <FilterBar
        searchRef={searchRef}
        query={query}
        facets={facets}
        sort={sort}
        stats={lib.stats}
        activeGap={activeGap}
        view={view}
        tagsOpen={tagsOpen}
        panelActive={!!(facets.include.length || facets.exclude.length || facets.actor)}
        detailOpen={detailOpen}
        loadedCount={items.length}
        total={lib.total}
        selectedCount={selection.length}
        onQuery={setQuery}
        onFacets={patchFacets}
        onGap={applyGap}
        onSort={setSort}
        onView={setView}
        onToggleTags={() => setTagsOpen(!tagsOpen)}
        onToggleDetail={() => {
          setDetailOpen(!detailOpen)
          setDetailHidden(false)
        }}
        onSelectAll={() => {
          selectAll()
          focusList()
        }}
        onClearSelection={() => {
          clearSelection()
          focusList()
        }}
      />
      <div className="flex min-h-0 flex-1">
        {tagsOpen && (
          <SidePanel tab={panelTab} tagCount={lib.tags.length} actorCount={lib.actors.length}
            tagsActive={!!(facets.include.length || facets.exclude.length)} actorsActive={facets.actor !== null} onTab={setPanelTab}>
            {panelTab === 'tags' ? (
              <TagPanel tags={lib.tags} include={facets.include} exclude={facets.exclude} matchAll={matchAll} onMatchAll={setMatchAll}
                onInclude={toggleInclude} onExclude={toggleExclude} onRemove={removeFilter}
                onClear={() => patchFacets({ include: [], exclude: [] })} />
            ) : (
              <ActorPanel actors={lib.actors} error={lib.actorsError} active={facets.actor} onPick={(actor) => patchFacets({ actor })} />
            )}
          </SidePanel>
        )}
        <section className="flex min-w-0 flex-1 flex-col">
          {(allMatched || (selectMode === 'page' && lib.total > selection.length)) && (
            <SelectAllBanner allMatched={allMatched} selectedCount={selection.length} total={lib.total}
              onSelectMatched={() => {
                setSelectMode('matched')
                focusList()
              }}
              onClear={() => {
                clearSelection()
                focusList()
              }} />
          )}
          <div className="relative min-h-0 flex-1">
            <div
              ref={scrollRef}
              data-scroll-root
              tabIndex={0}
              onKeyDown={onListKey}
              onClick={clearSelection}
              className="h-full overflow-y-auto outline-none"
            >
              {placeholder ?? (
                <div className={cx(view === 'list' && 'media-list')}>
                  {view === 'list' && <ListHeader sort={sort} onSort={(by) => setSort(nextSort(sort, by))} />}
                  <div
                    ref={listRef}
                    role="listbox"
                    aria-label="媒体文件"
                    aria-multiselectable
                    className={cx(view === 'grid' && 'grid gap-1 p-2.5', selection.length > 0 && 'pb-16')}
                    style={view === 'grid' ? { gridTemplateColumns: `repeat(auto-fill, minmax(${cardSize}px, 1fr))` } : undefined}
                  >
                    {items.map((item) => (
                      <Item key={item.contentKey} item={item} focused={item.contentKey === focusKey}
                        selected={allMatched || picked.has(item.contentKey)}
                        onPick={pick} onOpen={openItem} onReveal={revealItem} onMenu={showMenu} />
                    ))}
                  </div>
                  <div ref={sentinelRef} className="h-px" />
                </div>
              )}
            </div>
            {selectedCount > 1 && (
              <SelectionBar count={selectedCount} allMatched={allMatched} hasVideos={hasVideos} taskRunning={taskRunning} preparing={preparing}
                localFallback={localFallback}
                onAdd={() => void openBatchDialog('add')} onRemove={() => void openBatchDialog('remove')}
                onAssignActor={() => void openBatchDialog('assign')}
                onVlm={() => runOnSelection('vlm_tag')} onEnrich={() => runOnSelection('enrich_plot')} onClear={clearSelection} />
            )}
          </div>
          <footer className="flex h-8 shrink-0 items-center gap-3 border-t border-line px-3 text-2xs text-faint">
            <span className="tabular-nums">{lib.loading && !items.length ? '正在读取…' : `已加载 ${fmt(items.length)} / ${fmt(lib.total)} 项`}</span>
            {lib.error && items.length > 0 && <span className="min-w-0 truncate text-danger">刷新失败：{lib.error}</span>}
            {view === 'grid' && (
              <input type="range" min={130} max={320} step={2} value={cardSize} aria-label="缩略图大小" title="缩略图大小"
                onChange={(e) => setCardSize(Number(e.target.value))} className="ml-auto h-1 w-24" />
            )}
          </footer>
        </section>
        {showDetail && focused && (
          <DetailDrawer
            item={focused}
            taskRunning={taskRunning}
            missing={missing.paths.has(focused.fullPath)}
            onRemoveMissing={missing.ask}
            drafts={drafts}
            people={people}
            subtitleRevision={subtitleRevision}
            onSubtitle={subtitleOne}
            identifyWeb={identifyWeb}
            identifyReady={identifyReady}
            useAvscan={useAvscan}
            onIdentifyWeb={setIdentifyWeb}
            onIdentify={(i) => startTask('media_identify', 'selected', {}, [i])}
            onOpenSettings={onOpenSettings}
            onClose={() => {
              setDetailHidden(true)
              focusList()
            }}
            onPreview={setLook}
            onRename={setRenaming}
            onUpdateMeta={updateMeta}
            onRate={rate}
            onEditEnd={focusList}
            onOpen={openItem}
            onReveal={revealItem}
            onCopyPath={(i) => void copyPath(i)}
            onAddTags={(i, tags) => void editTags([i], tags, 'add')}
            onRemoveTag={(i, tag) => void editTags([i], [tag], 'remove')}
            onFilterTag={includeTag}
            onSearch={setQuery}
            onActor={filterByActor}
            onOpenPerson={onOpenPerson}
            onVlm={(i) => startTask('vlm_tag', 'selected', {}, [i])}
            onEnrich={enrichOne}
          />
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menuEntries(menu.item)} onClose={closeMenu} />}
      {look && (
        <QuickLookModal items={items} total={lib.total} item={look} returnFocus={scrollRef}
          onChange={browse} onLoadMore={loadMore} onOpen={openItem} onReveal={revealItem} onClose={() => setLook(undefined)} />
      )}
      {identify.visible && identify.result && (
        <IdentifyDialog run={identify.result} onApply={identify.apply} onOpen={openItem} onClose={identify.close} />
      )}
      {(dialog?.mode === 'assign' || dialog?.mode === 'assignFolder') && (
        <AssignActorDialog items={dialog.items} byFolder={dialog.mode === 'assignFolder'} actors={lib.actors} personNames={people.names}
          onClose={() => setDialog(undefined)} onSubmit={assignActor} />
      )}
      {renaming && <RenameMediaModal key={renaming.contentKey} item={renaming} onSubmit={renameMedia} onClose={() => setRenaming(undefined)} />}
      {missing.asking && (
        <RemoveMissingDialog item={missing.asking} known={missing.paths.has(missing.asking.fullPath)} onClose={missing.close} onConfirm={missing.remove} />
      )}
      {missing.purgeAsking && (
        <PurgeMissingDialog roots={config.roots} onClose={missing.close} onConfirm={() => missing.purge(config.roots)} />
      )}
      {dialog?.mode === 'add' && (
        <AddTagDialog items={dialog.items} known={lib.tags} onClose={() => setDialog(undefined)}
          onSubmit={(tags) => {
            setDialog(undefined)
            void editTags(dialog.items, tags, 'add')
          }} />
      )}
      {dialog?.mode === 'remove' && (
        <RemoveTagDialog items={dialog.items} onClose={() => setDialog(undefined)}
          onSubmit={(tags) => {
            setDialog(undefined)
            void editTags(dialog.items, tags, 'remove')
          }} />
      )}
    </div>
  )
}
