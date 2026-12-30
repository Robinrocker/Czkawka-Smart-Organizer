import type {
  ActorStat, AiProgress, AiTask, AiTaskResult, AppConfig, ApplyPersonAvatarRequest, ApplyPersonAvatarResult, AvscanFrameRequest, AvscanFrameResult, BatchAssignActorRequest, ClearFaceMode, CommitManualFacesRequest, CommitManualFacesResult, DedupAiResult, DedupCompare,
  DedupFileType, DedupGroup, DedupScanResult, ExportFaceResult, ExtractFaceCandidatesRequest, ExtractFaceCandidatesResult, ExtractVideoFrameRequest, FacePerson, FaceSample, FaceSearchResult, IntakeChatRequest, IntakeChatResult, IntakeExecResult, IntakePlanRequest, IntakeState,
  IntakeUpdateRequest, LibraryStats, LookupUnnamedPersonResult, MediaIdentity, MediaItem, MediaMetadataUpdate, MediaPreviewResult, QuarantineBatch, QuarantineResult, RenameMediaFileRequest, RenameMediaFileResult, RestoreResult,
  SearchApiKeys, SearchApiStatus, SearchParams, SearchPersonAvatarsRequest, SearchPersonAvatarsResult, SearchResult, SubtitleStatus, TagStat, UpdatePersonProfileRequest, VideoFrameResult, VocabTag,
} from '../types'

export interface Api {
  getConfig(): Promise<AppConfig>
  saveConfig(config: AppConfig): Promise<AppConfig>
  pickFolder(): Promise<string | null>
  stats(roots: string[] | null): Promise<LibraryStats>
  tags(roots: string[] | null): Promise<TagStat[]>
  actors(roots: string[] | null): Promise<ActorStat[]>
  search(params: SearchParams): Promise<SearchResult>
  thumbnail(item: Pick<MediaItem, 'fullPath' | 'fileType'>): Promise<string | null>
  mediaPreview(path: string, kind: string): Promise<MediaPreviewResult>
  /** 查同目录、同名的外挂字幕，只读 */
  checkMediaSubtitles(path: string): Promise<SubtitleStatus>
  /** 抽取视频某一时刻的画面，只读；后端一次只处理一个 */
  extractVideoFrame(req: ExtractVideoFrameRequest): Promise<VideoFrameResult>
  /** 用一张画面到 AVScan 搜番号，只读；最长约 25 秒，与其它 AI 任务互不影响 */
  searchFrameAvscan(req: AvscanFrameRequest): Promise<AvscanFrameResult>
  /** 在原目录内改名并同步索引；目标已存在时拒绝，中途失败会全部还原 */
  renameMediaFile(req: RenameMediaFileRequest): Promise<RenameMediaFileResult>
  addTags(contentKeys: string[], tags: string[]): Promise<{ changed: number }>
  removeTags(contentKeys: string[], tags: string[]): Promise<{ changed: number }>
  openFile(fullPath: string): Promise<void>
  reveal(fullPath: string): Promise<void>
  runTask(task: AiTask): Promise<AiTaskResult>
  cancelTask(): Promise<void>
  onProgress(cb: (p: AiProgress) => void): Promise<() => void>
  searchApiStatus(): Promise<SearchApiStatus>
  saveSearchApiKeys(keys: SearchApiKeys): Promise<unknown>
  tagVocab(): Promise<VocabTag[]>
  saveTagVocab(vocab: VocabTag[]): Promise<unknown>
  /** 只删除「向量自动」来源的标签，返回删除的条数 */
  clearAutoTags(roots: string[] | null): Promise<{ changed: number }>
  facePersons(roots: string[] | null, query?: string | null): Promise<FacePerson[]>
  faceThumbnail(thumbPath: string): Promise<string | null>
  personMedia(args: { personId: number; roots: string[] | null; limit?: number; offset?: number }): Promise<SearchResult>
  personFaces(personId: number, limit?: number): Promise<FaceSample[]>
  setPersonCover(personId: number, faceId: number): Promise<{ changed: number }>
  /** rating 为 0–5，0 表示清除评分 */
  setMediaRating(contentKey: string, rating: number): Promise<{ changed: number }>
  setPersonRating(personId: number, rating: number): Promise<{ changed: number }>
  updatePersonProfile(req: UpdatePersonProfileRequest): Promise<{ changed: number }>
  /** 为未命名人物查候选演员名，只读；联网时只发送番号 */
  lookupUnnamedPerson(personId: number): Promise<LookupUnnamedPersonResult>
  /** 导出封面头像并在资源管理器中定位；openUrl 为 true 时同时用浏览器打开识图网页，不会自动上传 */
  exportPersonFace(personId: number, openUrl: boolean): Promise<ExportFaceResult>
  /** 返回删除的人脸样本数 */
  clearFaces(mode: ClearFaceMode): Promise<{ changed: number }>
  applyIdentity(identity: MediaIdentity): Promise<{ changed: number }>
  updateMetadata(req: MediaMetadataUpdate): Promise<{ changed: number }>
  /** 从索引移除一条失效路径，不碰磁盘；文件仍在时后端会拒绝 */
  removeMissingMediaItem(contentKey: string, path: string): Promise<{ changed: number }>
  /** 移除范围内磁盘上已不存在的路径记录，空数组表示全库；未连接的磁盘会跳过，返回移除的条数 */
  purgeMissingMediaItems(roots: string[]): Promise<{ changed: number }>
  /** 把一位演员写进多个文件，返回有改动的文件数 */
  batchAssignActor(req: BatchAssignActorRequest): Promise<{ changed: number }>
  renamePerson(personId: number, name: string, syncToMediaActor: boolean): Promise<{ changed: number }>
  mergePersons(targetPersonId: number, sourcePersonIds: number[]): Promise<{ changed: number }>
  splitFaces(faceIds: number[], newName: string | null): Promise<{ personId: number; movedFaces: number }>
  /** 只删人脸库记录与未锁定的演员名，不动媒体文件；ignoreDir 把名字记入非演员目录 */
  deleteFacePerson(personId: number, ignoreDir?: boolean): Promise<{ changed: number }>
  /** 返回删除的人脸样本数；未命名人物的样本删光后，人物随之清理 */
  deleteFaceSamples(faceIds: number[]): Promise<{ changed: number }>
  pickImage(): Promise<string | null>
  searchByFace(args: { imagePath: string; roots: string[] | null; minSim?: number; limit?: number }): Promise<FaceSearchResult>
  /** 从一个视频里抽帧找人脸，只读，不写人脸库 */
  extractFaceCandidates(req: ExtractFaceCandidatesRequest): Promise<ExtractFaceCandidatesResult>
  /** 把选中的候选人脸归入人物，并把已命名人物的名字写进该文件的演员字段 */
  commitManualFaces(req: CommitManualFacesRequest): Promise<CommitManualFacesResult>
  /** 联网为一位已命名人物搜备选头像，只读，不写人脸库 */
  searchPersonAvatars(req: SearchPersonAvatarsRequest): Promise<SearchPersonAvatarsResult>
  /** 把选中的备选头像设为封面并锁定 */
  applyPersonAvatar(req: ApplyPersonAvatarRequest): Promise<ApplyPersonAvatarResult>
  dedupScan(args: { roots: string[]; fileType?: DedupFileType }): Promise<DedupScanResult>
  dedupAnalyze(args: { groups: DedupGroup[]; mode?: string; includeVisual?: boolean }): Promise<DedupAiResult>
  dedupCompare(args: { pathA: string; pathB: string }): Promise<DedupCompare>
  dedupQuarantine(args: { groups: DedupGroup[]; roots: string[]; outDir?: string | null; allowUsb?: boolean }): Promise<QuarantineResult>
  quarantineBatches(): Promise<QuarantineBatch[]>
  restoreBatch(args: { dirPath: string }): Promise<RestoreResult>
  intakeState(): Promise<IntakeState>
  runIntakePlan(req: IntakePlanRequest): Promise<IntakeState>
  runIntakeChat(req: IntakeChatRequest): Promise<IntakeChatResult>
  applyIntakePending(req: { overwriteManual?: boolean }): Promise<IntakeState>
  updateIntakePlans(req: IntakeUpdateRequest): Promise<IntakeState>
  /** 只移动已勾选的条目 */
  executeIntakePlans(req: { leaveLnk?: boolean }): Promise<IntakeExecResult>
  resetIntakeSession(): Promise<IntakeState>
}

/** 浏览器里打开时没有 Tauri 运行时，自动改用演示数据。 */
export const isTauri = '__TAURI_INTERNALS__' in window

async function tauriApi(): Promise<Api> {
  const [{ invoke }, { listen }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ])
  return {
    getConfig: () => invoke('get_app_config'),
    saveConfig: (config) => invoke('save_app_config', { config }),
    pickFolder: () => invoke('pick_folder'),
    stats: (roots) => invoke('get_library_stats', { roots }),
    tags: (roots) => invoke('list_all_tags', { roots }),
    actors: (roots) => invoke('list_all_actors', { roots }),
    search: (params) => invoke('search_media', { params }),
    thumbnail: ({ fullPath, fileType }) => invoke('get_media_thumbnail', { fullPath, fileType }),
    mediaPreview: (path, kind) => invoke('get_media_preview', { path, kind }),
    checkMediaSubtitles: (path) => invoke('check_media_subtitles', { path }),
    extractVideoFrame: (req) => invoke('extract_video_frame', { req }),
    searchFrameAvscan: (req) => invoke('search_frame_avscan', { req }),
    renameMediaFile: (req) => invoke('rename_media_file', { req }),
    addTags: (contentKeys, tags) => invoke('add_manual_tags', { contentKeys, tags }),
    removeTags: (contentKeys, tags) => invoke('remove_manual_tags', { contentKeys, tags }),
    openFile: (fullPath) => invoke('open_file', { fullPath }),
    reveal: (fullPath) => invoke('reveal_in_explorer', { fullPath }),
    runTask: (task) => invoke('run_ai_task', { task }),
    cancelTask: () => invoke('cancel_ai_task'),
    onProgress: (cb) => listen<AiProgress>('ai-progress', (e) => cb(e.payload)),
    searchApiStatus: () => invoke('get_search_api_status'),
    saveSearchApiKeys: (keys) => invoke('save_search_api_keys', { ...keys }),
    tagVocab: () => invoke('get_tag_vocab'),
    saveTagVocab: (vocab) => invoke('save_tag_vocab', { vocab }),
    clearAutoTags: (roots) => invoke('clear_auto_tags', { roots }),
    facePersons: (roots, query) => invoke('list_face_persons', { roots, query }),
    faceThumbnail: (thumbPath) => invoke('get_face_thumbnail', { thumbPath }),
    personMedia: (args) => invoke('list_person_media', args),
    personFaces: (personId, limit) => invoke('list_person_faces', { personId, limit }),
    setPersonCover: (personId, faceId) => invoke('set_face_person_cover', { personId, faceId }),
    setMediaRating: (contentKey, rating) => invoke('set_media_rating', { contentKey, rating }),
    setPersonRating: (personId, rating) => invoke('set_person_rating', { personId, rating }),
    updatePersonProfile: (req) => invoke('update_person_profile', { req }),
    lookupUnnamedPerson: (personId) => invoke('lookup_unnamed_person', { personId }),
    exportPersonFace: (personId, openUrl) => invoke('export_person_face_for_lookup', { personId, openUrl }),
    clearFaces: (mode) => invoke('clear_face_data', { mode }),
    applyIdentity: (req) => invoke('apply_media_identity', { req }),
    updateMetadata: (req) => invoke('update_media_metadata', { req }),
    removeMissingMediaItem: (contentKey, path) => invoke('remove_missing_media_item', { contentKey, path }),
    purgeMissingMediaItems: (roots) => invoke('purge_missing_media_items', { roots }),
    batchAssignActor: (req) => invoke('batch_assign_actor', { req }),
    renamePerson: (personId, name, syncToMediaActor) => invoke('rename_face_person', { personId, name, syncToMediaActor }),
    mergePersons: (targetPersonId, sourcePersonIds) => invoke('merge_face_persons', { targetPersonId, sourcePersonIds }),
    splitFaces: (faceIds, newName) => invoke('split_faces_to_new_person', { faceIds, newName }),
    deleteFacePerson: (personId, ignoreDir) => invoke('delete_face_person', { personId, ignoreDir }),
    deleteFaceSamples: (faceIds) => invoke('delete_face_samples', { faceIds }),
    pickImage: () => invoke('pick_image_file'),
    searchByFace: (args) => invoke('search_by_face_image', args),
    extractFaceCandidates: (req) => invoke('extract_face_candidates', { req }),
    commitManualFaces: (req) => invoke('commit_manual_faces', { req }),
    searchPersonAvatars: (req) => invoke('search_person_avatars', { req }),
    applyPersonAvatar: (req) => invoke('apply_person_avatar', { req }),
    dedupScan: (args) => invoke('run_dedup_scan', args),
    dedupAnalyze: (args) => invoke('run_dedup_ai_analyze', args),
    dedupCompare: (args) => invoke('compare_dedup_images', args),
    dedupQuarantine: (args) => invoke('execute_dedup_quarantine', args),
    quarantineBatches: () => invoke('list_quarantine_batches'),
    restoreBatch: (args) => invoke('restore_quarantine_batch', args),
    intakeState: () => invoke('get_intake_state'),
    runIntakePlan: (req) => invoke('run_intake_plan', { req }),
    runIntakeChat: (req) => invoke('run_intake_chat', { req }),
    applyIntakePending: (req) => invoke('apply_intake_pending', { req }),
    updateIntakePlans: (req) => invoke('update_intake_plans', { req }),
    executeIntakePlans: (req) => invoke('execute_intake_plans', { req }),
    resetIntakeSession: () => invoke('reset_intake_session'),
  }
}

// 演示数据按需加载，正式客户端不会执行这段代码
export const api: Api = isTauri ? await tauriApi() : (await import('./mock')).mockApi
