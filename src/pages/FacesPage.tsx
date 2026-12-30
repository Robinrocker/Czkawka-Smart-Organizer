import { useCallback, useEffect, useRef, useState } from 'react'
import { AvatarPickerModal } from '../components/AvatarPickerModal'
import { DuplicatePersonsDialog } from '../components/DuplicatePersonsDialog'
import type { EnrollRequest } from '../components/EnrollOptions'
import { FaceMatches, type FaceSearch } from '../components/FaceMatches'
import { FacesToolbar } from '../components/FacesToolbar'
import { ManualFaceModal } from '../components/ManualFaceModal'
import { PersonDetail } from '../components/PersonDetail'
import type { ProfileChange } from '../components/PersonProfile'
import { PersonWall } from '../components/PersonWall'
import { RenamePersonDialog } from '../components/RenamePersonDialog'
import { useToast } from '../components/Toast'
import { outcomeToast, type AiTaskState } from '../hooks/useAiTask'
import { useDuplicates } from '../hooks/useDuplicates'
import { useFacePersons } from '../hooks/useFacePersons'
import { useFileActions } from '../hooks/useFileActions'
import { usePref } from '../hooks/usePref'
import { useRoots } from '../hooks/useRoots'
import type { SearchApiState } from '../hooks/useSearchApi'
import { CLUSTER_THRESHOLD, MATCH_LIMIT, personLabel } from '../lib/faces'
import { api } from '../lib/ipc'
import { faceThumbs } from '../lib/thumbs'
import { fmt } from '../lib/utils'
import type { AiTask, AppConfig, ApplyPersonAvatarResult, ClearFaceMode, CommitManualFacesRequest, CommitManualFacesResult, ExportFaceResult, FacePerson, LookupUnnamedPersonResult, MediaItem, WebAvatarCandidate } from '../types'

interface FacesPageProps {
  config: AppConfig
  ai: AiTaskState
  searchApi: SearchApiState
  /** 其它页面移动了媒体文件时递增，触发原地刷新 */
  revision: number
  /** 正在显示本页；结果弹窗只在本页弹出 */
  active: boolean
  onSave(config: AppConfig): Promise<boolean>
  onOpenSettings(): void
  /** 人物名写进了媒体库的人物字段 */
  onLibraryChange(): void
  /** 其它页面要求打开的人物名，处理后由 onPersonOpened 清掉 */
  personToOpen?: string
  onPersonOpened(): void
  onOpenActorInLibrary(name: string): void
}

export function FacesPage({
  config, ai, searchApi, revision: outerRevision, active, onSave, onOpenSettings, onLibraryChange, personToOpen, onPersonOpened, onOpenActorInLibrary,
}: FacesPageProps) {
  const notify = useToast()
  const { attempt } = useFileActions()
  const roots = useRoots(config)
  const { persons, loading, error, reload, patch } = useFacePersons(roots, config.dbPath)
  const [threshold, setThreshold] = usePref('faceThreshold', CLUSTER_THRESHOLD)
  const [unnamedOnly, setUnnamedOnly] = usePref('faceUnnamedOnly', true)
  const [femaleOnly, setFemaleOnly] = usePref('faceFemaleOnly', true)
  const [autoName, setAutoName] = usePref('faceAutoName', true)
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<FacePerson>()
  const [search, setSearch] = useState<FaceSearch>()
  const [renaming, setRenaming] = useState<FacePerson>()
  const [extracting, setExtracting] = useState<{ person: FacePerson; video?: MediaItem }>()
  const [choosingAvatar, setChoosingAvatar] = useState<FacePerson>()
  const [lookup, setLookup] = useState<LookupUnnamedPersonResult>()
  const [picking, setPicking] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [revision, setRevision] = useState(0)

  // 列表刷新后用最新资料；已不在当前范围内的沿用打开时的
  const person = opened && (persons.find((p) => p.personId === opened.personId) ?? opened)
  const refresh = useCallback(async () => {
    setRevision((n) => n + 1)
    return reload()
  }, [reload])
  // 任务可能跑很久，期间目录范围会变；完成时用最新的刷新函数
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  const seenRevision = useRef(outerRevision)
  useEffect(() => {
    if (seenRevision.current === outerRevision) return
    seenRevision.current = outerRevision
    void refreshRef.current()
  }, [outerRevision])

  useEffect(() => {
    if (!personToOpen) return
    let live = true
    void attempt('打开人物', async () => {
      // 按全库查找：人物可能只出现在当前目录范围之外的文件里
      const found = (await api.facePersons(null, personToOpen)).find((p) => p.name === personToOpen)
      if (!live) return
      setSearch(undefined)
      setOpened(found)
      if (!found) notify('info', `人脸库里已经没有「${personToOpen}」`)
    }).then(() => live && onPersonOpened())
    return () => {
      live = false
    }
  }, [personToOpen])

  const duplicates = useDuplicates(ai, active, async (moved, people) => {
    // 正在查看的人物被并走时，改为显示并入的那位
    setOpened((old) => (old && moved.has(old.personId) ? people.get(moved.get(old.personId)!) : old))
    onLibraryChange()
    await refreshRef.current()
  })

  // ---- 扫描与聚类
  const runTask = async (task: AiTask) => {
    notify(...outcomeToast(await ai.run(task)))
    await refreshRef.current()
  }
  const scan = async () => {
    await runTask({ kind: 'face_scan', scope: 'roots', roots: config.roots, clusterThreshold: threshold, unnamedOnly, femaleOnly, autoName })
    // 归入已知演员与自动命名都会写媒体库的人物字段
    onLibraryChange()
  }
  const enroll = async (request: EnrollRequest) => {
    await runTask({ kind: 'face_enroll', ...request })
    onLibraryChange()
  }
  const recluster = (value: number) => {
    setThreshold(value)
    void runTask({ kind: 'face_recluster', clusterThreshold: value })
  }

  const nameAll = async (allowWeb: boolean) => {
    const result = await ai.run({ kind: 'face_auto_name', allowWeb })
    const { named = 0, skipped = 0, totalUnnamed = 0 } = result
    if (!result.ok) notify(...outcomeToast(result))
    else if (!totalUnnamed) notify('info', '没有未命名的人物')
    else if (!named) notify('info', `${fmt(totalUnnamed)} 位未命名人物都缺少可靠依据，没有命名`)
    else notify('ok', `成功命名 ${fmt(named)} 位人物${skipped ? `，另有 ${fmt(skipped)} 位依据不足` : ''}`)
    // 取消时已命名的部分同样写进了媒体库
    if (named) onLibraryChange()
    await refreshRef.current()
  }
  /** 处理全部已命名人物 */
  const fetchAvatars = async (overwrite: boolean) => {
    const result = await ai.run({ kind: 'face_fetch_avatars', overwrite })
    const { total = 0, updated = 0, failures = [] } = result
    if (!result.ok) {
      const [tone, text] = outcomeToast(result)
      notify(tone, tone === 'error' && updated ? `${text}（已更新的 ${fmt(updated)} 位头像会保留）` : text)
    } else if (!total) notify('info', '没有已命名的人物，请先给人物起名')
    else {
      const missed = failures.slice(0, 3).map(([name]) => name).join('、')
      notify(updated ? 'ok' : 'info', `${result.summary}${missed && `未找到：${missed}${failures.length > 3 ? ' 等' : ''}`}`)
    }
    // 同一人物的新头像沿用原来的文件路径，不清缓存会一直显示旧图
    faceThumbs.clear()
    await refreshRef.current()
  }
  /** 不指定人物时处理全部已命名人物；人工锁定的档案由引擎跳过 */
  const fetchProfiles = async (overwrite: boolean, target?: FacePerson) => {
    const result = await ai.run({ kind: 'face_fetch_profiles', overwrite, ...(target && { personIds: [target.personId] }) })
    const { total = 0, updated = 0, failures = [] } = result
    if (!result.ok) {
      const [tone, text] = outcomeToast(result)
      notify(tone, tone === 'error' && updated ? `${text}（已补全的 ${fmt(updated)} 位会保留）` : text)
    } else if (target) {
      if (updated) notify('ok', `已更新「${target.name}」的档案`)
      else notify('info', `没有更新「${target.name}」的档案：${failures[0]?.[1] ?? '档案已锁定，或人物已不存在'}`)
    } else if (!total) notify('info', '没有已命名的人物，请先给人物起名')
    else notify(updated ? 'ok' : 'info', result.summary)
    await refreshRef.current()
    if (target) await syncOpened(target.personId)
  }
  const refreshCovers = async () => {
    const result = await ai.run({ kind: 'face_refresh_covers' })
    if (!result.ok || result.updated === undefined) notify(...outcomeToast(result))
    else if (result.updated) notify('ok', `已更换 ${fmt(result.updated)} 位人物的本地封面`)
    else notify('info', '未锁定的本地封面都已是最合适的，没有更换')
    faceThumbs.clear()
    await refreshRef.current()
  }
  const clearFaces = async (mode: ClearFaceMode) => {
    setClearing(true)
    await attempt(mode === 'all' ? '清空人脸库' : '清理男性人脸样本', async () => {
      const { changed } = await api.clearFaces(mode)
      setSearch(undefined)
      if (mode === 'all') {
        setOpened(undefined)
        duplicates.reset()
        notify('ok', `已清空人脸库，删除 ${fmt(changed)} 张人脸样本，现在可以重新扫描`)
      } else if (changed) notify('ok', `已清理 ${fmt(changed)} 张男性人脸样本`)
      else notify('info', '没有标记为男性的人脸样本。旧版扫描的样本没有性别信息，需要清空后重扫')
      await refreshRef.current()
    })
    setClearing(false)
  }

  // ---- 以脸搜图
  const searchBy = async (imagePath: string) => {
    const result = await ai.searchByFace({ imagePath, roots, limit: MATCH_LIMIT })
    if (result.cancelled) return notify('info', '已取消以脸搜图')
    if (!result.ok) return notify('error', `以脸搜图失败：${result.error || '未知原因'}`)
    setSearch({ imagePath, roots, matches: result.matches })
  }
  const pickAndSearch = async () => {
    let imagePath: string | null = null
    setPicking(true)
    await attempt('选择照片', async () => {
      imagePath = await api.pickImage()
    })
    setPicking(false)
    if (imagePath) await searchBy(imagePath)
  }

  // ---- 人物编辑
  const rename = (target: FacePerson, name: string, sync: boolean) => attempt('保存人物名', async () => {
    await api.renamePerson(target.personId, name, sync)
    setOpened((old) => (old?.personId === target.personId ? { ...old, name } : old))
    const synced = sync && !!name
    notify('ok', name ? `已保存为「${name}」${synced ? '，并同步到媒体库人物' : ''}` : '已恢复为未命名')
    if (synced) onLibraryChange()
    await refresh()
  })
  const merge = (target: FacePerson, sources: FacePerson[]) => attempt('合并人物', async () => {
    const { changed } = await api.mergePersons(target.personId, sources.map((p) => p.personId))
    notify('ok', `已合并到「${personLabel(target)}」，移入 ${fmt(changed)} 张人脸`)
    duplicates.absorbed(target, sources)
    await refresh()
  })
  const split = (faceIds: number[], newName: string) => attempt('拆分人物', async () => {
    const { personId, movedFaces } = await api.splitFaces(faceIds, newName || null)
    notify('ok', `已把 ${fmt(movedFaces)} 张人脸拆分为「${personLabel({ personId, name: newName })}」`)
    await refresh()
  })

  const removePerson = (target: FacePerson, ignoreDir: boolean) => attempt('移除人物', async () => {
    await api.deleteFacePerson(target.personId, ignoreDir)
    setOpened(undefined)
    duplicates.removed(target.personId)
    notify('ok', `已从人脸库移除「${personLabel(target)}」${ignoreDir ? '，并加入非演员目录忽略名单' : ''}`)
    onLibraryChange()
    await refresh()
  })
  const deleteSamples = (target: FacePerson, faceIds: number[]) => attempt('删除误检样本', async () => {
    const { changed } = await api.deleteFaceSamples(faceIds)
    faceThumbs.clear()
    // 按全库核对：人物可能只是不在当前目录范围内。读取失败时留在原处，由刷新提示
    const everyone = await api.facePersons(null).catch(() => undefined)
    const left = everyone?.find((p) => p.personId === target.personId)
    const emptied = !!everyone && !left
    if (emptied) duplicates.removed(target.personId)
    if (left) setOpened((old) => (old?.personId === target.personId ? left : old))
    else if (emptied) {
      // 未命名的人物已被后端清理；已命名的仍保留名字，只是没有样本了
      const bare = { ...target, fileCount: 0, faceCount: 0, ...(faceIds.includes(target.coverFaceId ?? -1) && { coverFaceId: null, coverThumbPath: '' }) }
      setOpened((old) => (old?.personId !== target.personId ? old : target.name ? bare : undefined))
    }
    notify('ok', `已删除 ${fmt(changed)} 张误检样本${emptied && !target.name ? '，未命名人物已没有样本，一并移除' : ''}`)
    await refresh()
  })

  /** 写入成功后就地更新人物墙与详情，再在后台核对 */
  const applyPatch = (personId: number, part: Partial<FacePerson>) => {
    patch(personId, part)
    setOpened((old) => (old?.personId === personId ? { ...old, ...part } : old))
    void reload()
  }
  const rate = ({ personId }: FacePerson, rating: number) => attempt('保存评分', async () => {
    await api.setPersonRating(personId, rating)
    applyPatch(personId, { rating })
  })
  const updateProfile = ({ personId, name }: FacePerson, change: ProfileChange) => attempt(change.profileLocked === false ? '解锁档案' : '保存档案', async () => {
    const { changed } = await api.updatePersonProfile({ personId, ...change })
    if (!changed) {
      void reload()
      throw new Error('人脸库中没有发生改动，已重新读取人物')
    }
    applyPatch(personId, { ...change, profileLocked: change.profileLocked ?? true })
    notify('ok', change.profileLocked === false ? `已解锁「${name}」的档案，联网补全可以更新` : `已保存「${name}」的档案并锁定`)
  })

  // ---- 未命名人物查名
  const lookupName = async (target: FacePerson) => {
    const { personId } = target
    const result = await ai.track<LookupUnnamedPersonResult>('face_lookup', () => api.lookupUnnamedPerson(personId),
      (error) => ({ ok: false, personId, candidates: [], codesChecked: 0, summary: '', error }))
    if (!result.ok && !result.cancelled) return notify('error', `查名字失败：${result.error || result.summary || '未知原因'}`)
    if (!result.ok) notify('info', result.candidates.length ? '已取消，已查到的候选仍可选用' : '已取消查名字')
    // 取消时没有新结果就保留上一次的
    if (result.ok || result.candidates.length) setLookup({ ...result, personId })
  }
  const exportFace = async ({ personId }: FacePerson) => {
    let result: ExportFaceResult | undefined
    await attempt('导出头像', async () => {
      result = await api.exportPersonFace(personId, false)
      // 头像已导出但资源管理器没能打开时，后端只在 summary 里说明
      const located = !result.summary.includes('未能')
      notify(located ? 'ok' : 'info', `${located ? '已导出正脸头像并在资源管理器中选中，可自行拖到识图网站查询' : '已导出正脸头像，但未能在资源管理器中选中'}：${result.exportedPath}`)
    })
    return result
  }

  const setCover = (target: FacePerson, faceId: number) => attempt('设为封面', async () => {
    await api.setPersonCover(target.personId, faceId)
    const shown = (await reload())?.find((p) => p.personId === target.personId)
    // 人物墙只显示目录范围内的人脸，范围外的封面要切回全库才看得到
    if (shown && shown.coverFaceId !== faceId) notify('info', '已设为封面。它来自当前目录范围之外的文件，切回全库后显示')
    else notify('ok', `已更新「${personLabel(target)}」的封面`)
  })

  /** 人物可能在当前目录范围之外，详情里的资料按全库更新 */
  const syncOpened = async (personId: number) => {
    const latest = (await api.facePersons(null).catch(() => undefined))?.find((p) => p.personId === personId)
    if (latest) setOpened((old) => (old?.personId === personId ? latest : old))
  }
  /** 返回是否写入成功；弹窗可以先关，刷新在后台继续 */
  const applyAvatar = async ({ personId, name }: FacePerson, { dataUrl, vecB64, quality }: WebAvatarCandidate) => {
    const result = await ai.track<ApplyPersonAvatarResult>('avatar_apply', () => api.applyPersonAvatar({ personId, dataUrl, vecB64, quality }),
      (error) => ({ ok: false, personId, coverFaceId: null, summary: '', error }))
    if (!result.ok) {
      if (result.cancelled) notify('info', '已取消，头像没有更换')
      else notify('error', `设置头像失败：${result.error || result.summary || '未知原因'}`)
      return false
    }
    notify('ok', result.summary || `已更新「${name}」的头像并锁定`)
    // 新头像沿用原来的文件路径，不清缓存会一直显示旧图
    faceThumbs.clear()
    void refreshRef.current().then(() => syncOpened(personId))
    return true
  }
  /** 返回是否写入成功；弹窗可以先关，刷新在后台继续 */
  const commitFaces = async (target: FacePerson, request: Omit<CommitManualFacesRequest, 'personId'>) => {
    const { personId } = target
    const result = await ai.track<CommitManualFacesResult>('face_commit', () => api.commitManualFaces({ personId, ...request }),
      (error) => ({ ok: false, added: 0, personId, coverFaceId: null, faceIds: [], summary: '', error }))
    if (!result.ok) {
      if (result.cancelled) notify('info', '已取消，没有加入人脸')
      else notify('error', `加入人脸失败：${result.error || result.summary || '未知原因'}`)
      return false
    }
    notify('ok', result.summary || `已为「${personLabel(target)}」加入人脸 ${fmt(result.added)} 张`)
    faceThumbs.clear()
    // 文件的演员字段与索引会一并更新
    onLibraryChange()
    void (async () => {
      const shown = (await refreshRef.current())?.find((p) => p.personId === personId)
      await syncOpened(personId)
      if (request.setCover && shown && shown.coverFaceId !== result.coverFaceId) notify('info', '新封面来自当前目录范围之外的文件，切回全库后显示')
    })()
    return true
  }

  const busy = !!ai.running || picking || clearing
  return (
    <div className="flex h-full flex-col">
      <FacesToolbar
        config={config}
        ai={ai}
        query={query}
        threshold={threshold}
        refreshing={loading}
        blocked={picking || clearing}
        unnamedOnly={unnamedOnly}
        femaleOnly={femaleOnly}
        autoName={autoName}
        webReady={searchApi.ready}
        duplicatesLeft={duplicates.run?.items.length ?? 0}
        onUnnamedOnly={setUnnamedOnly}
        onFemaleOnly={setFemaleOnly}
        onAutoName={setAutoName}
        onSaveConfig={onSave}
        onQuery={(next) => {
          // 查找针对人物墙，在详情或搜图结果里输入时回到人物墙
          setQuery(next)
          setOpened(undefined)
          setSearch(undefined)
        }}
        onScan={() => void scan()}
        onEnroll={(request) => void enroll(request)}
        onNameAll={(allowWeb) => void nameAll(allowWeb)}
        onFetchAvatars={(overwrite) => void fetchAvatars(overwrite)}
        onFetchProfiles={(overwrite) => void fetchProfiles(overwrite)}
        onFindDuplicates={(minSim, allowWeb) => void duplicates.find(minSim, allowWeb)}
        onShowDuplicates={() => void duplicates.show()}
        onRefreshCovers={() => void refreshCovers()}
        onClear={(mode) => void clearFaces(mode)}
        onOpenSettings={onOpenSettings}
        onRecluster={recluster}
        onSearchByFace={() => void pickAndSearch()}
        onRefresh={() => void refresh()}
        onCancel={() => void attempt('取消任务', ai.cancel)}
      />
      <div className="min-h-0 flex-1">
        {/* 人物墙保持挂载，返回时滚动位置不变 */}
        <div hidden={!!person || !!search} className="h-full">
          <PersonWall
            persons={persons}
            loading={loading}
            error={error}
            query={query}
            scoped={!!roots}
            taskRunning={busy}
            onOpen={setOpened}
            onRename={setRenaming}
            onMerge={merge}
            scanNote={`${unnamedOnly ? '跳过已有演员名的文件，' : ''}${femaleOnly ? '仅保留女性人脸' : '保留全部人脸'}，${autoName ? '扫描后自动命名' : '扫描后不自动命名'}`}
            onScan={() => void scan()}
            onReload={() => void refresh()}
            onClearQuery={() => setQuery('')}
          />
        </div>
        {search ? (
          <FaceMatches key={search.imagePath} search={search} outdated={search.roots !== roots} busy={busy}
            onBack={() => {
              setSearch(undefined)
              setOpened(undefined)
            }}
            onPickAnother={() => void pickAndSearch()} onRepeat={() => void searchBy(search.imagePath)} />
        ) : person && (
          <PersonDetail key={person.personId} person={person} persons={persons} roots={roots} dbPath={config.dbPath} revision={revision}
            busy={busy} webReady={searchApi.ready} onOpenSettings={onOpenSettings} onPickAvatar={setChoosingAvatar}
            onExtractFaces={(target, video) => setExtracting({ person: target, video })} onOpenInLibrary={onOpenActorInLibrary}
            lookup={lookup?.personId === person.personId ? lookup : undefined} onLookupName={(target) => void lookupName(target)} onExportFace={exportFace}
            onRate={rate} onFetchProfile={(target) => void fetchProfiles(true, target)} onUpdateProfile={updateProfile}
            onBack={() => setOpened(undefined)} onRename={rename} onSplit={split} onSetCover={setCover}
            onDeleteSamples={deleteSamples} onRemove={removePerson} />
        )}
      </div>
      {duplicates.visible && duplicates.run && (
        <DuplicatePersonsDialog run={duplicates.run} people={duplicates.people} progress={duplicates.progress}
          onEdit={duplicates.edit} onMerge={(keys) => void duplicates.merge(keys)} onClose={duplicates.close} />
      )}
      {extracting && (
        <ManualFaceModal person={extracting.person} video={extracting.video} roots={roots} ai={ai}
          onCommit={(request) => commitFaces(extracting.person, request)} onClose={() => setExtracting(undefined)} />
      )}
      {choosingAvatar && (
        <AvatarPickerModal person={choosingAvatar} ai={ai}
          onApply={(candidate) => applyAvatar(choosingAvatar, candidate)} onClose={() => setChoosingAvatar(undefined)} />
      )}
      {renaming && (
        <RenamePersonDialog person={renaming} persons={persons} onClose={() => setRenaming(undefined)}
          onSubmit={(name, sync) => {
            setRenaming(undefined)
            void rename(renaming, name, sync)
          }} />
      )}
    </div>
  )
}
