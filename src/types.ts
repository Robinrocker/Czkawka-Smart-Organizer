// 与 src-tauri 的 IPC 契约一一对应（camelCase）。

export type ThemeMode = 'system' | 'dark' | 'light'

export interface AppConfig {
  dbPath: string
  pythonExe: string
  engineDir: string
  roots: string[]
  theme: ThemeMode
}

export interface LibraryStats {
  totalIndexed: number
  totalTagged: number
  totalImages: number
  totalVideos: number
  totalTags: number
  /** 没有任何标签的图片与视频 */
  untaggedCount: number
  /** 没有剧情简介的视频 */
  missingPlotCount: number
  /** 其中已识别出编号、可以直接补剧情的视频 */
  codeMissingPlotCount: number
  dbExists: boolean
  dbPath: string
}

export interface TagStat {
  tag: string
  count: number
  sources: string[]
}

export interface ActorStat {
  actor: string
  count: number
}

export type FileTypeFilter = 'all' | 'image' | 'video'

/** web_not_found：联网查过、确认暂无资料且仍没有剧情的视频 */
export type PlotStatusFilter = 'all' | 'has_plot' | 'short_plot' | 'no_plot' | 'web_not_found'
export type TagStatusFilter = 'all' | 'untagged' | 'auto_only' | 'has_manual'
export type CodeStatusFilter = 'all' | 'has_code' | 'no_code'
export type CaptionStatusFilter = 'all' | 'has_caption' | 'no_caption'
export type ActorStatusFilter = 'all' | 'has_actor' | 'no_actor'
export type CompilationStatusFilter = 'all' | 'only' | 'exclude'
/** 只针对视频；none 连同还没扫描过的一起算 */
export type SubtitleStatusFilter = 'all' | 'has' | 'none'
/** 只针对视频；unknown 为还判断不出的 */
export type MosaicStatusFilter = 'all' | 'censored' | 'uncensored' | 'unknown'

/** 索引里记录的字幕状态：外挂 / 内封 / 画面硬字幕 / 没有；空串为还没扫描 */
export type SubtitleKind = '' | 'external' | 'embedded' | 'hardsub' | 'none'
/** 有码 / 无码；空串为未知 */
export type MosaicStatus = '' | 'censored' | 'uncensored'

export type SortBy = 'path' | 'mtime' | 'size' | 'duration' | 'tag_count' | 'name' | 'rating' | 'release_year'
export type SortDir = 'asc' | 'desc'

export interface SearchParams {
  roots?: string[] | null
  includeTags: string[]
  excludeTags: string[]
  matchAllTags: boolean
  query: string
  fileType: FileTypeFilter
  /** 剧情简介状态，缺省为 'all'；'short_plot' 为已有但不足 60 字 */
  plotStatus?: PlotStatusFilter
  tagStatus?: TagStatusFilter
  codeStatus?: CodeStatusFilter
  captionStatus?: CaptionStatusFilter
  actorStatus?: ActorStatusFilter
  /** 合集：不限 / 仅合集 / 排除合集，缺省为 'all' */
  compilationStatus?: CompilationStatusFilter
  subtitleStatus?: SubtitleStatusFilter
  mosaicStatus?: MosaicStatusFilter
  /** 精确匹配人物，缺省不限 */
  actor?: string | null
  /** 最低评分 1–5；0 或缺省不限 */
  minRating?: number
  sortBy?: SortBy
  sortDir?: SortDir
  limit?: number
  offset?: number
}

export interface MediaItem {
  contentKey: string
  fullPath: string
  name: string
  fileType: 'image' | 'video' | 'other'
  code: string
  actor: string
  title: string
  caption: string
  plotSummary: string
  tags: string[]
  tagSources: Record<string, string[]>
  /** 字节 */
  size?: number | null
  /** Unix 时间戳，秒 */
  mtime?: number | null
  /** 秒 */
  duration?: number | null
  width?: number | null
  height?: number | null
  /** 演员、剧情与画面描述由人工确认过，AI 任务不再覆盖 */
  manualLocked?: boolean
  /** 联网查资料的结果：空串未查 / found / not_found */
  webStatus?: string
  /** 剧情来源：local_av / web / nfo / manual；没有剧情或旧数据没有记录时为 null */
  plotSource?: string | null
  /** 1–5 星，0 或缺省为未评分 */
  rating?: number
  /** 发行或拍摄年份，1970–2030；没有记录时为 null */
  releaseYear?: number | null
  /** 合集或多人剪辑，由后端按文件名、演员人数与标签判断 */
  isCompilation?: boolean
  subtitleStatus?: SubtitleKind
  mosaicStatus?: MosaicStatus
}

/** 与视频同目录、同名的外挂字幕；文件不在磁盘上时视为没有 */
export interface SubtitleStatus {
  hasExternal: boolean
  subtitlePaths: string[]
}

/** 快速预览：图片为高清图，视频为 3×3 关键帧拼图 */
export interface MediaPreviewResult {
  path: string
  kind: string
  dataUrl: string
  width: number
  height: number
  frameCount: number
  cached: boolean
}

export interface ExtractVideoFrameRequest {
  path: string
  /** 秒；不传时由后端选取开头附近的一帧 */
  timestampSec?: number
}

/** 指定时刻的单帧高清画面，长边不超过 1280 */
export interface VideoFrameResult {
  path: string
  /** 实际抽到的时刻，超出片长时会退回到结尾之前 */
  timestampSec: number
  /** 视频总时长，秒 */
  duration: number
  dataUrl: string
  width: number
  height: number
}

/** 用一张画面搜番号：dataUrl 与 path 二选一，都有时用 dataUrl。画面会上传到 AVScan，不含文件名与路径 */
export interface AvscanFrameRequest {
  /** Base64 图片，不超过 8 MiB */
  dataUrl?: string
  /** 图片直接读取；视频由后端按 timeSec 另抽一帧 */
  path?: string
  timeSec?: number
  /** 1–20，后端缺省为 8 */
  limit?: number
}

export interface AvscanMatchItem {
  videoCode: string
  /** 百分制，0–100 */
  similarity: number
  /** 命中画面在原片中的时间点，如 01:34:10；未知时为空串 */
  timestamp: string
  thumbUrl: string
  /** 没取到缩略图时为空串 */
  thumbDataUrl: string
}

export interface AvscanFrameResult {
  ok: boolean
  results: AvscanMatchItem[]
  error?: string | null
}

/** 只改文件名并同步索引，不含番号；文件留在原目录，扩展名不变 */
export interface RenameMediaFileRequest {
  contentKey: string
  path: string
  /** 不含扩展名 */
  newStem: string
  /** 同名的字幕与 .nfo 一起改名，后端缺省为 true */
  renameCompanions?: boolean
}

export interface RenameMediaFileResult {
  ok: boolean
  oldPath: string
  newPath: string
  newName: string
  /** 一起改名的伴随文件，改名后的完整路径 */
  renamedCompanions: string[]
  summary: string
}

/** 不传的字段保留原值，空串表示清空；改动任一字段会自动锁定 */
export interface MediaMetadataUpdate {
  contentKey: string
  actor?: string
  /** 1970–2030，null 表示清空 */
  releaseYear?: number | null
  plotSummary?: string
  caption?: string
  subtitleStatus?: SubtitleKind
  /** 空串表示改回未知 */
  mosaicStatus?: MosaicStatus
  manualLocked?: boolean
}

/** contentKeys 与 folderPath 同时给出时，后端取两者的并集 */
export interface BatchAssignActorRequest {
  contentKeys?: string[]
  /** 含子目录 */
  folderPath?: string
  actor: string
  /** 缺省为 append：保留原有演员，简繁同名不重复添加 */
  mode?: 'append' | 'replace'
  /** 缺省为 true；false 只是不新增锁定，已有的锁定保留 */
  lockManual?: boolean
}

export interface SearchResult {
  total: number
  items: MediaItem[]
}

/** 媒体库的打标、剧情、反查与字幕任务 */
export type TagTaskKind = 'auto_tag' | 'vlm_tag' | 'enrich_plot' | 'media_identify' | 'subtitle_generate'
export type AiTaskKind = TagTaskKind | 'normalize_tags' | 'backfill_release_years' | 'scan_video_attributes' | 'face_scan' | 'face_enroll' | 'face_recluster' | 'face_auto_name' | 'face_fetch_avatars' | 'face_fetch_profiles' | 'face_find_duplicates' | 'face_refresh_covers'

/** 选中项 / 全部筛选结果 / 当前目录范围 */
export type TaskScope = 'selected' | 'matched' | 'roots'

export interface AiTask {
  kind: AiTaskKind
  scope?: TaskScope
  paths?: string[]
  searchParams?: SearchParams | null
  roots?: string[] | null
  minScore?: number
  /** 仅人脸任务：同一人物所需的最低相似度 */
  clusterThreshold?: number
  /** face_scan、face_enroll：跳过判定为男性的人脸，后端缺省为 true */
  femaleOnly?: boolean
  /** 仅 face_scan：归类后按演员字段、文件夹名与文件名给未命名人物起名，后端缺省为 true */
  autoName?: boolean
  /** 仅 face_scan：跳过演员字段已有内容的文件，后端缺省为 true */
  unnamedOnly?: boolean
  /** 仅 face_enroll：一级子目录名即演员名；不传时按媒体库已有的演员建档 */
  actorRoot?: string
  /** 仅 face_enroll：每位演员抽取的代表作数，后端缺省为 3 */
  samplesPerActor?: number
  /** 仅 face_fetch_avatars、face_fetch_profiles：只处理这些人物；不传或空数组表示全部已命名人物 */
  personIds?: number[]
  /**
   * face_fetch_avatars：连同已锁定的封面（含手动选定的）一起替换；
   * face_fetch_profiles：重查已有档案的人物并以新值替换，人工锁定的始终跳过；
   * subtitle_generate：已有外挂字幕的视频也重新获取；
   * scan_video_attributes：已有码制的视频也重新判断，人工锁定的除外；字幕状态每次都重新检测。后端缺省为 false
   */
  overwrite?: boolean
  /** 仅 face_find_duplicates：两位人物的人脸相似度达到这个值才列为候选，后端缺省为 0.38 */
  minSim?: number
  /** enrich_plot、media_identify、face_auto_name、face_find_duplicates、subtitle_generate、backfill_release_years：允许通过已配置的搜索 API 联网 */
  allowWeb?: boolean
  /** 仅 subtitle_generate：没有网上字幕时由本地 Whisper 听写，后端缺省为 true；与 allowWeb 不能同时关闭 */
  localWhisper?: boolean
  /** 仅 subtitle_generate：非中文字幕由本地模型翻成中文，后端缺省为 true */
  translateZh?: boolean
  /** 仅 scan_video_attributes：读取内封字幕轨，后端缺省为 true */
  checkEmbedded?: boolean
  /** 仅 scan_video_attributes：抽 24 帧 OCR 检测画面硬字幕，较慢，后端缺省为 false */
  checkHardsub?: boolean
  /** 仅 media_identify：无番号视频先抽 4 帧到 AVScan 搜番，不需要搜索 Key；allowWeb 为 false 时不生效，后端缺省为 true */
  useAvscan?: boolean
  /** 仅 enrich_plot：已有剧情不足该字数时重新补全；不传或 0 表示已有剧情一律跳过 */
  minPlotChars?: number
  /** 仅 enrich_plot：没有番号或已确认网上查无资料的视频，改由本地音画生成剧情与标签，后端缺省为 false */
  localFallback?: boolean
  /** 仅 enrich_plot：已有剧情也重新生成，人工锁定的仍然跳过，后端缺省为 false */
  force?: boolean
}

export interface AiTaskResult {
  ok: boolean
  summary: string
  error?: string
  /** 仅 media_identify；取消或模型启动失败时，已完成的部分照样返回 */
  identifyItems?: IdentifyItem[]
  /** 仅 face_find_duplicates；取消时已得出的候选照样返回 */
  duplicatePairs?: DuplicatePersonPair[]
  /** 以下仅 normalize_tags：检查、改为标准词与删除的标签条数，以及有改动的文件数 */
  scanned?: number
  renamed?: number
  removed?: number
  filesUpdated?: number
  /** face_auto_name、face_fetch_avatars、face_fetch_profiles、subtitle_generate、backfill_release_years、scan_video_attributes */
  skipped?: number
  /** 以下仅 face_auto_name */
  named?: number
  totalUnnamed?: number
  /** face_fetch_avatars、face_refresh_covers：更换了头像或封面的人物数；face_fetch_profiles：补全了档案的人物数；backfill_release_years：补上年份的视频数；scan_video_attributes：状态有变化的视频数 */
  updated?: number
  /** 以下仅 backfill_release_years：年份分别来自本地 NFO、历史缓存与联网补查的视频数 */
  nfoFilled?: number
  cacheFilled?: number
  webFilled?: number
  /** 以下仅 scan_video_attributes：各状态的视频数 */
  hasSubtitle?: number
  noSubtitle?: number
  censored?: number
  uncensored?: number
  unknownMosaic?: number
  /** 以下仅 subtitle_generate：联网找到与本地生成的视频数，以及写入的字幕（最多 50 条） */
  webFound?: number
  generated?: number
  subtitlePaths?: string[]
  /** 以下仅 face_fetch_avatars、face_fetch_profiles、subtitle_generate、backfill_release_years 与 scan_video_attributes（后两项没有 failures）；中途出错或取消时，已完成的照样保留 */
  total?: number
  failed?: number
  /** [人名, 原因] */
  failures?: Array<[string, string]>
}

export interface DuplicatePersonSummary {
  personId: number
  name: string
  coverFaceId: number | null
  mediaCount: number
  faceCount: number
}

/** 疑似同一人的两位已命名人物，由用户确认后才合并 */
export interface DuplicatePersonPair {
  personA: DuplicatePersonSummary
  personB: DuplicatePersonSummary
  /** 人脸特征的余弦相似度，0–1；没有可比对的人脸时为 0 */
  faceSim: number
  /** 名字片段相同，如「甲-乙」与「乙」 */
  nameOverlap: boolean
  /** confirmed 联网资料显示为同一人 / unknown 查过但无法确定 / unchecked 未联网核实 */
  webVerdict: 'confirmed' | 'unknown' | 'unchecked'
  webEvidence: string
  suggestedTargetId: number
  suggestedName: string
  aliases: string[]
  confidence: 'high' | 'medium' | 'low'
  reason: string
}

/** matched 读到明确番号 / candidates 联网候选 / unresolved 未定位番号 / failed 无法处理 */
export type IdentifyStatus = 'matched' | 'candidates' | 'unresolved' | 'failed'

export interface IdentifyCandidate {
  code: string
  title: string
  /** 多人以顿号分隔 */
  actor: string
  /** 引擎返回 high / medium / low；契约允许数字 */
  confidence: string | number | null
  reason: string
  plotHint: string
  /** avscan 表示由画面比对得出 */
  source?: string | null
}

export interface IdentifyItem {
  /** 文件无法处理时为空串 */
  contentKey: string
  path: string
  name: string
  /** 人脸库认出的已命名人物 */
  detectedActors: string[]
  visualSummary: string
  /** 画面或水印中读出的番号与片名 */
  ocrCode: string
  ocrTitle?: string
  error?: string
  candidates: IdentifyCandidate[]
  bestGuess?: unknown
  status: IdentifyStatus | ''
}

/** 写入数据库的作品资料：非空字段会覆盖原值，空缺的保持不变 */
export interface MediaIdentity {
  contentKey: string
  code?: string
  actor?: string
  title?: string
  plotSummary?: string
  caption?: string
  /** 人工锁定的文件已有演员、剧情或画面描述时，缺省拒绝写入；true 表示仍要覆盖 */
  forceOverwriteLocked?: boolean
}

/** non_female 只删除判定为男性的样本；all 连同人物与扫描记录一起清空 */
export type ClearFaceMode = 'non_female' | 'all'

export interface AiProgress {
  message: string
  percent?: number
}

export interface SearchApiStatus {
  serperConfigured: boolean
  tavilyConfigured: boolean
  /** 脱敏预览，前端从不接触完整 Key */
  serperMasked: string
  tavilyMasked: string
  /** 已配置的 Key 个数；旧后端不返回 */
  serperCount?: number
  tavilyCount?: number
  /** 每个 Key 的脱敏预览，顺序与配置一致；旧后端不返回 */
  serperMasks?: string[]
  tavilyMasks?: string[]
  configPath: string
}

export interface SearchApiKeys {
  serperKey?: string | null
  tavilyKey?: string | null
  clearSerper?: boolean
  clearTavily?: boolean
  /** true 时追加到现有列表末尾，否则替换 */
  append?: boolean
  /** 删除单个 Key，下标对应 serperMasks / tavilyMasks */
  removeSerperIndex?: number
  removeTavilyIndex?: number
}

export interface VocabTag {
  tag: string
  prompt: string
  category: string
}

export interface FacePerson {
  personId: number
  /** 空串表示尚未命名 */
  name: string
  fileCount: number
  faceCount: number
  coverFaceId: number | null
  coverThumbPath: string
  /** 1–5 星，0 为未评分 */
  rating: number
  birthYear: number | null
  heightCm: number | null
  /** 35–120 */
  weightKg?: number | null
  bustCm: number | null
  waistCm: number | null
  hipCm: number | null
  /** 单个大写字母，空串表示没有 */
  cup: string
  profileNote: string
  /** 演员个人特点，最多 10 个 */
  profileTags?: string[]
  /** 人工编辑过档案，联网补全不再覆盖 */
  profileLocked: boolean
}

/** 演员档案里可以编辑的字段 */
export type PersonProfile = Pick<FacePerson, 'birthYear' | 'heightCm' | 'weightKg' | 'bustCm' | 'waistCm' | 'hipCm' | 'cup' | 'profileNote' | 'profileTags'>

/** 不传的字段保留原值，null、空串或空数组表示清空；不传 profileLocked 时保存即锁定 */
export interface UpdatePersonProfileRequest extends Partial<PersonProfile> {
  personId: number
  profileLocked?: boolean
}

export interface NameCandidate {
  name: string
  /** 单人作品计 2 票、合演计 1 票，本地线索按把握折算，可能是小数 */
  votes: number
  /** actor / folder / filename / web */
  source: string
  /** 线索所在作品的番号，没有则为空串 */
  sampleCode: string
}

/** 只读，不改动人物；取消时 ok 为 false，已得出的候选照样返回 */
export interface LookupUnnamedPersonResult {
  ok: boolean
  personId: number
  candidates: NameCandidate[]
  /** 联网查过的番号数 */
  codesChecked: number
  summary: string
  error: string | null
}

export interface ExportFaceResult {
  ok: boolean
  exportedPath: string
  openedUrl: boolean
  summary: string
}

export interface FaceSample {
  faceId: number
  contentKey: string
  fullPath: string
  name: string
  /** 视频中的出现时间，秒；图片为 0 */
  frameSec: number
  detScore: number
  /** 正面清晰度，0–1；旧版扫描的样本为 0 或缺失 */
  quality?: number | null
  /** 1 为男性，0 为女性；旧版扫描的样本没有 */
  gender?: number | null
  thumbPath: string
}

export interface FaceMatch {
  item: MediaItem
  /** 人脸特征的余弦相似度，0–1 */
  similarity: number
  frameSec: number
  thumbPath: string
}

export interface FaceSearchResult {
  ok: boolean
  matches: FaceMatch[]
  error?: string | null
}

/** 从视频画面里抽出的一张候选人脸；选中后原样交回后端写入 */
export interface ManualFaceCandidate {
  /** 由画面时刻与人脸位置决定，同一文件多次抽取不冲突 */
  id: string
  /** 出现时间，秒；图片为 0 */
  frameSec: number
  bbox: number[]
  detScore: number
  /** 正面清晰度，0–1 */
  quality: number
  /** 1 为男性，0 为女性，判断不出时为 null */
  gender: number | null
  dataUrl: string
  vecB64: string
}

export interface ExtractFaceCandidatesRequest {
  path: string
  /** 均匀抽取的帧数，后端缺省 12，最多 24 */
  maxFrames?: number
  /** 只看这些时间点（秒），最多 12 个；指定后不再均匀抽帧 */
  timestamps?: number[]
  /** 仅均匀抽帧：没有清晰正脸时逐轮补抽到 24、48 帧，后端缺省为 false */
  autoExpand?: boolean
  /** 仅指定时间点：前后各这么多秒内连拍，每处只留最清晰的一帧；0 或缺省不连拍 */
  burstRadius?: number
}

export interface ExtractFaceCandidatesResult {
  ok: boolean
  path: string
  /** 秒；图片或读不到时长时为 0 */
  duration: number
  /** 没有检测到人脸时 ok 仍为 true，这里为空 */
  candidates: ManualFaceCandidate[]
  /** 抽帧轮数与实际识别的画面数；旧版引擎不返回 */
  roundsUsed?: number
  framesChecked?: number
  summary: string
  error: string | null
}

export interface CommitManualFacesRequest {
  personId: number
  path: string
  /** 第一张用作封面 */
  candidates: ManualFaceCandidate[]
  /** true 换封面并锁定；缺省只在人物没有封面时补上，不锁定 */
  setCover?: boolean
}

export interface CommitManualFacesResult {
  ok: boolean
  /** 新归入的张数，原本就属于该人物的不计 */
  added: number
  personId: number
  coverFaceId: number | null
  faceIds: number[]
  summary: string
  error: string | null
}

export interface SearchPersonAvatarsRequest {
  personId: number
  /** 后端缺省 8 */
  limit?: number
  /** 补充关键词，如「近照」；用来换一批结果 */
  queryExtra?: string
}

/** 联网搜到的一张备选头像；选中后把图片与向量原样交回后端写入 */
export interface WebAvatarCandidate {
  id: string
  dataUrl: string
  vecB64: string
  /** 正面清晰度，0–1 */
  quality: number
  /** 与本人本地人脸的余弦相似度；没有本地人脸可比对时为 null */
  similarity: number | null
  detScore: number
  title: string
  /** 图片所在网页，缺失时为图片地址 */
  sourceUrl: string
}

export interface SearchPersonAvatarsResult {
  ok: boolean
  personId: number
  name: string
  /** 没有合适的图片时 ok 仍为 true，这里为空 */
  candidates: WebAvatarCandidate[]
  summary: string
  error: string | null
}

export interface ApplyPersonAvatarRequest {
  personId: number
  dataUrl: string
  vecB64: string
  quality?: number
}

export interface ApplyPersonAvatarResult {
  ok: boolean
  personId: number
  coverFaceId: number | null
  summary: string
  error: string | null
}

/** 查重的文件类型范围，取值与引擎的选项文字一致 */
export type DedupFileType = '全部文件' | '仅图片/RAW' | '仅视频' | '仅图片+视频' | '仅文档/压缩包'

export interface DedupFile {
  path: string
  name: string
  /** 盘符，如 “D:” */
  drive: string
  /** NVMe / SATA / USB；U 盘与识别不到的磁盘是说明文字 */
  bus: string
  folderClass: string
  depth: number
  /** Unix 时间戳，秒 */
  mtime: number
  size: number
  isKeep: boolean
}

export interface DedupGroup {
  id: number
  /** 单份大小，字节 */
  size: number
  crossDrive: boolean
  /** 附近有可执行文件，可能是便携软件的资料 */
  nearProgram: boolean
  /** 规则 / AI推荐 / 待复核 / 人工 */
  aiStatus: string
  aiCategory: string
  aiReason: string
  selected: boolean
  /** 保留项在 files 中的下标 */
  keepIndex: number
  files: DedupFile[]
}

export interface DedupScanResult {
  ok: boolean
  outDir: string
  summary: string
  groups: DedupGroup[]
  error?: string
}

export interface DedupAiResult {
  ok: boolean
  groups: DedupGroup[]
  summary: string
  error?: string
}

export interface DedupCompare {
  ok: boolean
  verdict: string
  reason: string
  globalDiff: number
  maxBlockDiff: number
  edgeDiff: number
  previewA: string
  previewB: string
  /** 差异最大的区域，0–1 归一化坐标 */
  box?: { x: number; y: number; w: number; h: number } | null
  error?: string
}

export interface QuarantineResult {
  ok: boolean
  moved: number
  skipped: number
  failed: number
  outDir: string
  summary: string
  error?: string
}

export interface QuarantineBatch {
  batchId: string
  dirPath: string
  createdAt: string
  movedCount: number
  restoredCount: number
  totalBytes: number
}

export interface RestoreResult {
  ok: boolean
  restored: number
  skipped: number
  failed: number
  summary: string
  error?: string
}

// ---------------------------------------------------------------- 智能入库

/** 按文件逐个分拣，或把一级子文件夹当作整体 */
export type IntakeMode = 'files' | 'folders'
export type IntakeConfidence = 'high' | 'medium' | 'low' | 'review' | 'manual'
export type IntakeAdvisor = 'qwen4' | 'chat4b'

export interface IntakePlanItem {
  id: number
  sourcePath: string
  relPath: string
  name: string
  isDir: boolean
  size: number
  fileCount: number
  /** 目标目录完整路径；空串表示尚未指定 */
  targetDir: string
  /** 相对目标分类库的路径 */
  targetRel: string
  /** 目标目录还不存在，移入时才新建 */
  createDir: boolean
  confidence: IntakeConfidence
  reason: string
  selected: boolean
  manual: boolean
  code?: string
  /** 人脸库认出的人物 */
  faceActor?: string
  subtitleStatus?: string
}

export interface IntakeCategoryItem {
  path: string
  relPath: string
  name: string
  count: number
}

export interface IntakeChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp?: string
}

export interface IntakeRuleItem {
  id: string
  description: string
  targetRel: string
  ruleType: string
}

export interface IntakeState {
  hasSession: boolean
  sourceRoot: string
  targetRoot: string
  mode: IntakeMode
  useFaceLink: boolean
  plans: IntakePlanItem[]
  categories: IntakeCategoryItem[]
  chatHistory: IntakeChatMessage[]
  rules: IntakeRuleItem[]
  /** 军师推演出的方案还没有应用到计划 */
  hasPending: boolean
  pendingSummary: string
  faceLinkedCount: number
  summary: string
}

export interface IntakePlanRequest {
  sourceRoot: string
  targetRoot: string
  mode?: IntakeMode
  useFaceLink?: boolean
  allowWeb?: boolean
}

export interface IntakeChatRequest {
  message: string
  advisorModel?: IntakeAdvisor
  allowWeb?: boolean
  /** 抽取画面检查烧录字幕，比只看外挂与内封字幕慢 */
  checkHardsub?: boolean
  applyImmediately?: boolean
}

export interface IntakeReassign {
  ids: number[]
  targetDir: string
  createDir?: boolean
  reason?: string
}

export interface IntakeUpdateRequest {
  toggleIds?: Array<{ id: number; selected: boolean }>
  reassign?: IntakeReassign
  removeRuleId?: string
}

export interface IntakeChatResult {
  ok: boolean
  reply: string
  state: IntakeState
  pendingSummary?: string
  webBlocked?: Array<{ source: string; reason: string }>
  appliedRulesCount?: number
  error?: string
}

export interface IntakeExecResult {
  ok: boolean
  moved: number
  failed: number
  skipped: number
  createdDirs: string[]
  summary: string
  logPath?: string
  errors: Array<{ source: string; error: string }>
  state: IntakeState
}
