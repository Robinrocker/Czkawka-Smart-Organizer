// 浏览器预览用的演示数据：内容全部虚构，不读取任何真实文件。
import type { ActorStat, AiTask, AppConfig, DuplicatePersonPair, DuplicatePersonSummary, FaceSample, IdentifyCandidate, IdentifyItem, IntakePlanItem, ManualFaceCandidate, MediaItem, NameCandidate, PersonProfile, SearchParams, TagStat, VocabTag, WebAvatarCandidate } from '../types'
import { CLEAR_QUALITY, DUPLICATE_SIM, mergeProfileTags, PROFILE_LIMITS, PROFILE_TAG_MAX } from './faces'
import { IDENTIFY_LIMIT } from './identify'
import { pathKey, planKind } from './intake'
import type { Api } from './ipc'
import { createDedupMock } from './mockDedup'
import { createIntakeMock, intakeScene } from './mockIntake'
import { drawContactSheet, drawFrame, drawPhoto, photoSize } from './mockPreviews'
import { drawPortrait, LOOKS } from './mockPortraits'
import { YEAR_RANGE } from './metadata'
import { foldName } from './names'
import { splitPath, stemProblem } from './rename'
import { withManualTags, withoutManualTags } from './sources'
import { detectCompilation, fmt, splitActors } from './utils'

// 演示延时，模拟真实调用的异步节奏
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** 固定种子，刷新后数据一致。 */
function rng(seed: number) {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type SceneKind = 'sea' | 'city' | 'hills' | 'snow' | 'forest'

interface Scene {
  kind: SceneKind
  dusk: number
  place: string
  caption: string
  auto: string[]
  vlm: string[]
}

const SCENES: Scene[] = [
  { kind: 'sea', dusk: 0, place: '海边日落', caption: '落日贴近海平面，浪花在沙滩上留下反光。', auto: ['海滩', '日落', '户外'], vlm: ['逆光', '海浪', '金色时刻'] },
  { kind: 'city', dusk: 1, place: '城市夜景', caption: '高楼灯光倒映在江面，远处有桥。', auto: ['夜景', '城市', '建筑'], vlm: ['霓虹', '江面', '天际线'] },
  { kind: 'hills', dusk: 2, place: '山间清晨', caption: '晨雾停在山谷里，近处是起伏的草坡。', auto: ['山景', '户外', '晨雾'], vlm: ['远山', '层次感', '草坡'] },
  { kind: 'snow', dusk: 3, place: '雪山徒步', caption: '雪线以上天空清澈，山脊轮廓分明。', auto: ['雪景', '山景', '旅行'], vlm: ['雪山', '蓝天', '徒步'] },
  { kind: 'forest', dusk: 4, place: '林间小路', caption: '阳光穿过树冠，小路通向树林深处。', auto: ['森林', '绿色', '户外'], vlm: ['树影', '小路', '静谧'] },
  { kind: 'sea', dusk: 5, place: '海岛假期', caption: '浅滩海水由青转蓝，云层很低。', auto: ['海滩', '旅行', '蓝天'], vlm: ['海岛', '浅滩', '夏日'] },
  { kind: 'city', dusk: 6, place: '黄昏街区', caption: '黄昏的街区轮廓，窗户陆续亮起灯。', auto: ['城市', '日落', '建筑'], vlm: ['剪影', '街区', '暖色调'] },
]

const FILMS = [
  { title: '灯塔来信', actor: '林知夏', plot: '守塔人的女儿回到海岛整理旧物，意外发现一叠从未寄出的信。她循着信中的地址逐一拜访，拼出父亲沉默半生的原因。', tags: ['悬疑', '亲情', '海岛'] },
  { title: '末班列车', actor: '周以宁', plot: '暴雪让末班列车停在无名小站，六名乘客各怀心事。天亮之前，每个人都必须决定要不要继续这趟旅程。', tags: ['群像', '雪夜', '剧情'] },
  { title: '城南旧事务所', actor: '陈叙', plot: '落魄侦探接下一桩寻猫委托，却牵出二十年前的旧城改造案。线索指向他曾经的搭档。', tags: ['侦探', '悬疑', '都市'] },
  { title: '风过山谷', actor: '沈清和', plot: '支教老师与村里最后一名学生相处一年，两人约定在山顶种下一片树林。', tags: ['治愈', '乡村', '成长'] },
  { title: '第七次日出', actor: '顾南星、陆行', plot: '两位天文爱好者在高原观测站反复错过日出，也反复错过说出心意的时机。', tags: ['爱情', '高原', '治愈'] },
]

/** 多人剪辑合集：靠演员人数、文件名或标签都能认出来；最后一部是双人合演，不算合集 */
const COMPILATIONS = [
  { title: '海岛与雪夜', file: '海岛与雪夜 精选集', actor: '林知夏、周以宁、顾南星、陈叙', plot: '四位演员的海岛与雪夜段落重新剪在一起，按季节排成四章，每章之间用一段空镜过渡。', tags: ['群像', '合集'] },
  { title: '治愈时刻', file: '治愈时刻', actor: '沈清和、顾南星、陆行', plot: '三部治愈题材短片的片段合辑，从山谷走到高原，再回到海边。', tags: ['治愈', '短片'] },
  { title: '年度群像', file: '年度群像 总集篇', actor: '林知夏、周以宁、陈叙、沈清和、顾南星、陆行、苏晚晴、白崎葵', plot: '年度作品回顾，八位演员各取一段代表性表演，结尾附幕后花絮。', tags: ['群像', '剧情'] },
  { title: '林知夏四小时', file: '林知夏 BEST 4時間', actor: '林知夏', plot: '林知夏出道以来的代表作选段，按年份排列。', tags: ['精选'] },
  { title: '高原来信', file: '高原来信', actor: '顾南星、陆行', plot: '两位天文爱好者多年后重回高原观测站，读到当年留给彼此的信。', tags: ['爱情', '高原'] },
]
const ALL_FILMS = [...FILMS, ...COMPILATIONS]

const FOLDERS = ['D:\\示例媒体\\旅行', 'D:\\示例媒体\\城市', 'E:\\示例影片\\剧集', 'E:\\示例影片\\短片']
const MANUAL = ['收藏', '待整理', '壁纸候选']
/** 早期任务留下的繁体同义词与空泛词，用来演示规范化清洗 */
const OLD_TAGS: Record<string, string[]> = {
  vlm_caption: ['高畫質', '画面精美'],
  plot_tag: ['懸疑', '剧情丰富'],
  nfo: ['劇情'],
}
const TAG_SYNONYMS: Record<string, string> = { 高畫質: '高画质', 懸疑: '悬疑', 劇情: '剧情' }
const VAGUE_TAGS = ['画面精美', '剧情丰富']

function build(): Array<MediaItem & { scene: number }> {
  const rand = rng(20261225)
  const some = <T,>(list: T[], p: number) => list.filter(() => rand() < p)
  return Array.from({ length: 326 }, (_, i) => {
    const scene = Math.floor(rand() * SCENES.length)
    const s = SCENES[scene]
    const video = rand() < 0.38
    const film = video && rand() < 0.7 ? FILMS[Math.floor(rand() * FILMS.length)] : null
    const enriched = film && rand() < 0.75
    const code = film ? `DEMO-${String(100 + i)}` : ''
    const name = film
      ? `${code} ${film.title}.mp4`
      : video ? `${s.place}_${String(i + 1).padStart(4, '0')}.mp4` : `${s.place}_${String(i + 1).padStart(4, '0')}.jpg`
    const item: MediaItem & { scene: number } = {
      scene,
      contentKey: `demo-${i}`,
      fullPath: `${FOLDERS[(video ? 2 : 0) + (rand() < 0.5 ? 0 : 1)]}\\${name}`,
      name,
      fileType: video ? 'video' : 'image',
      code,
      actor: enriched ? film.actor : '',
      title: film ? film.title : '',
      caption: '',
      plotSummary: enriched ? film.plot : '',
      tags: [],
      tagSources: {},
      // 有番号却没补到剧情的，多数是联网也查不到
      webStatus: enriched ? 'found' : film && i % 4 ? 'not_found' : '',
      plotSource: null,
    }
    // 用独立的随机序列，不影响上面已有的演示内容；少数文件缺少尺寸信息，与真实索引一致
    const attr = rng(i * 31 + 7)
    item.mtime = 1735689600 + Math.floor(attr() * 340 * 86400)
    if (attr() < 0.94) {
      const [width, height] = pick(video ? VIDEO_SIZES : IMAGE_SIZES, attr())
      Object.assign(item, { width, height })
      if (video) item.duration = Math.round(film ? 4200 + attr() * 4200 : 12 + attr() * 420)
    }
    item.size = Math.round(video ? (item.duration ?? 60) * (0.18 + attr() * 0.5) * 1e6 : (1.2 + attr() * 9) * 1e6)
    // 五分之一没有年份
    if (film && i % 5) item.releaseYear = 2020 + (i % 6)
    // 三分之一有评分，高分居多
    item.rating = attr() < 0.35 ? 5 - Math.floor(attr() ** 1.6 * 5) : 0
    if (rand() < 0.06) return item
    put(item, 'embed_auto', some(s.auto, 0.85))
    if (rand() < 0.45) {
      item.caption = s.caption
      put(item, 'vlm_caption', some(s.vlm, 0.8))
    }
    if (enriched) {
      const nfo = rand() < 0.4
      put(item, nfo ? 'nfo' : 'plot_tag', film.tags)
      // 少数旧剧情没有记录来源
      item.plotSource = i % 13 === 0 ? null : nfo ? 'nfo' : 'web'
    } else if (video && !film && i % 7 === 0) {
      const { plot, tags } = localPlot(item)
      Object.assign(item, { plotSummary: plot, plotSource: 'local_av' })
      put(item, 'plot_tag', tags)
    }
    if (rand() < 0.12) put(item, 'manual', [MANUAL[Math.floor(rand() * MANUAL.length)]])
    if (i % 6 === 3) {
      for (const [source, tags] of Object.entries(OLD_TAGS)) {
        if (Object.values(item.tagSources).some((s) => s.includes(source))) put(item, source, tags)
      }
    }
    // 手动标签即使写法不规范，清洗时也原样保留
    if (i % 60 === 15) put(item, 'manual', ['懸疑'])
    // 少数视频的资料由人工确认过，用来演示反查写入时的锁定冲突
    if (video && i % 9 === 0) Object.assign(item, { manualLocked: true, caption: '人工写的画面描述：节选自成片，仅供内部查看。', ...(enriched && { actor: '顾南星', plotSource: 'manual' }) })
    return item
  })
}

const VIDEO_SIZES = [[1920, 1080], [3840, 2160], [1280, 720], [1920, 800], [1080, 1920]]
const IMAGE_SIZES = [[4032, 3024], [6000, 4000], [3024, 4032], [2560, 1440]]
const pick = <T,>(list: T[], at: number) => list[Math.floor(at * list.length)]

function put(item: MediaItem, source: string, tags: string[]) {
  for (const tag of tags) {
    if (!item.tags.includes(tag)) item.tags.push(tag)
    const list = (item.tagSources[tag] ??= [])
    if (!list.includes(source)) list.push(source)
  }
}

/** 接在随机生成的内容后面，不影响已有条目 */
const buildCompilations = () => COMPILATIONS.map(({ title, file, actor, plot, tags }, n) => {
  const code = `DEMO-${501 + n}`
  const item: MediaItem & { scene: number } = {
    scene: n, contentKey: `demo-${500 + n}`, fullPath: `${FOLDERS[2]}\\${code} ${file}.mp4`, name: `${code} ${file}.mp4`, fileType: 'video',
    code, actor, title, caption: '', plotSummary: plot, tags: [], tagSources: {}, webStatus: 'found', plotSource: 'web',
    mtime: 1767225600 + n * 86400, width: 1920, height: 1080, duration: 14400 - n * 900, size: 6.2e9 - n * 5e8, rating: n % 2 ? 0 : 4, releaseYear: n % 2 ? null : 2024,
  }
  put(item, 'plot_tag', tags)
  return item
})
/** 与后端一致：每次读取时现算是否合集，没有年份时为 null，没有扫描过的状态为空串 */
const marked = (items: MediaItem[]) => items.map((i) => ({ ...i, releaseYear: i.releaseYear ?? null, subtitleStatus: i.subtitleStatus ?? '', mosaicStatus: i.mosaicStatus ?? '', isCompilation: detectCompilation(i) }))

/** 索引里还有、磁盘上已经不在的文件，用来演示清理失效条目 */
const MISSING = [[2, '已移走的样片.mp4'], [2, '改名前的旧文件.mp4'], [3, '已删除的短片.mp4'], [0, '已移走的照片.jpg']] as const
const buildMissing = () => MISSING.map(([folder, name], n): MediaItem & { scene: number } => ({
  scene: n, contentKey: `demo-${600 + n}`, fullPath: `${FOLDERS[folder]}\\${name}`, name, fileType: name.endsWith('.mp4') ? 'video' : 'image',
  code: '', actor: '', title: '', caption: '', plotSummary: '', tags: [], tagSources: {}, webStatus: '', plotSource: null, rating: 0,
}))
const missingPaths = new Set(MISSING.map(([folder, name]) => `${FOLDERS[folder]}\\${name}`))

let library = [...build(), ...buildCompilations(), ...buildMissing()]
/** 外挂字幕：contentKey → 接在视频主名后面的部分，约三分之一的视频已有 */
const subtitled = new Map(library.filter((i, n) => i.fileType === 'video' && !missingPaths.has(i.fullPath) && n % 3 === 0).map((i) => [i.contentKey, '.zh.srt']))
// 各种字幕与码制状态都有，也留一些没扫描过的
library.filter((i) => i.fileType === 'video').forEach((item, n) => {
  item.subtitleStatus = subtitled.has(item.contentKey) ? 'external' : (['embedded', 'none', 'hardsub', '', 'none'] as const)[n % 5]
  item.mosaicStatus = (['uncensored', 'censored', '', 'censored'] as const)[n % 4]
})
const subtitlePath = ({ contentKey, fullPath }: MediaItem) => {
  const { dir, stem } = splitPath(fullPath)
  return `${dir}${stem}${subtitled.get(contentKey)}`
}
let config: AppConfig = {
  dbPath: 'D:\\示例\\整理记录\\语义索引.sqlite',
  pythonExe: 'D:\\示例\\env\\Scripts\\python.exe',
  engineDir: 'D:\\示例\\Czkawka整理助手',
  roots: [],
  theme: 'dark',
}

let searchKeys = { serper: ['demo********0000'], tavily: [] as string[] }
const hasSearchKey = () => searchKeys.serper.length > 0 || searchKeys.tavily.length > 0
const avatarKeyError = '请先配置 Serper 或 Tavily 的 API Key，再联网获取头像'
let vocab: VocabTag[] = [
  { tag: '海滩', prompt: '沙滩与海浪 / a sandy beach by the sea', category: '景物' },
  { tag: '日落', prompt: '日落时分的天空 / a sunset sky', category: '景物' },
  { tag: '雪景', prompt: '积雪覆盖的风景 / a snowy landscape', category: '景物' },
  { tag: '森林', prompt: '茂密的树林 / a dense forest', category: '景物' },
  { tag: '城市', prompt: '城市街道与高楼 / a city with tall buildings', category: '地点' },
  { tag: '夜景', prompt: '夜晚的灯光 / a night scene with lights', category: '氛围' },
  { tag: '旅行', prompt: '旅途中拍摄的照片 / a travel photo', category: '活动' },
]

const inRoots = (item: MediaItem, roots?: string[] | null) =>
  !roots?.length || roots.some((r) => pathKey(item.fullPath).startsWith(`${pathKey(r)}\\`))

function matches(item: MediaItem, p: SearchParams) {
  if (!inRoots(item, p.roots) || (p.fileType !== 'all' && item.fileType !== p.fileType)) return false
  const plotLength = item.plotSummary.trim().length
  if (p.plotStatus === 'web_not_found' && (item.fileType !== 'video' || item.webStatus !== 'not_found' || plotLength)) return false
  if (p.plotStatus === 'short_plot' && !(plotLength > 0 && plotLength < 60)) return false
  const gaps: Array<[string | undefined, string]> = [
    [p.plotStatus === 'short_plot' || p.plotStatus === 'web_not_found' ? 'all' : p.plotStatus, item.plotSummary], [p.codeStatus, item.code], [p.captionStatus, item.caption], [p.actorStatus, item.actor],
  ]
  if (gaps.some(([status = 'all', text]) => status !== 'all' && !!text.trim() !== status.startsWith('has_'))) return false
  const manual = Object.values(item.tagSources).some((s) => s.includes('manual'))
  if (p.tagStatus === 'untagged' && item.tags.length) return false
  if (p.tagStatus === 'auto_only' && (!item.tags.length || manual)) return false
  if (p.tagStatus === 'has_manual' && !manual) return false
  if (p.actor && !splitActors(item.actor).includes(p.actor)) return false
  if (p.minRating && (item.rating ?? 0) < p.minRating) return false
  if (p.compilationStatus && p.compilationStatus !== 'all' && detectCompilation(item) !== (p.compilationStatus === 'only')) return false
  const { subtitleStatus: subtitle = 'all', mosaicStatus: mosaic = 'all' } = p
  if ((subtitle !== 'all' || mosaic !== 'all') && item.fileType !== 'video') return false
  // 与后端一致：没扫描过的也算无字幕
  if (subtitle !== 'all' && ['', 'none'].includes(item.subtitleStatus ?? '') !== (subtitle === 'none')) return false
  if (mosaic !== 'all' && (item.mosaicStatus || 'unknown') !== mosaic) return false
  if (p.excludeTags.some((t) => item.tags.includes(t))) return false
  const has = (t: string) => item.tags.includes(t)
  if (p.includeTags.length && !(p.matchAllTags ? p.includeTags.every(has) : p.includeTags.some(has))) return false
  const text = [item.fullPath, item.code, item.actor, item.title, item.caption, item.plotSummary, ...item.tags]
    .join('\n').toLowerCase()
  return p.query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w))
}

/** 与后端一致：缺少数据的排在最后，相同时按路径。 */
function sorted<T extends MediaItem>(list: T[], { sortBy = 'path', sortDir = 'asc' }: SearchParams): T[] {
  const value = (i: MediaItem) =>
    sortBy === 'path' ? i.fullPath : sortBy === 'name' ? i.name : sortBy === 'tag_count' ? i.tags.length : sortBy === 'release_year' ? i.releaseYear : i[sortBy]
  const sign = sortDir === 'asc' ? 1 : -1
  return [...list].sort((x, y) => {
    const a = value(x)
    const b = value(y)
    const byPath = x.fullPath.localeCompare(y.fullPath, 'zh-CN')
    if (a == null || b == null) return Number(a == null) - Number(b == null) || byPath
    const order = typeof a === 'string' ? a.localeCompare(String(b), 'zh-CN') : a - Number(b)
    return order * sign || byPath
  })
}

// ---------------------------------------------------------------- 演示缩略图

const SKIES = [
  ['#f9b16e', '#f68080', '#5b4b8a'], ['#1b2a4a', '#0d1730', '#070b18'], ['#dfe9e4', '#a9c4c6', '#5f8590'],
  ['#d7ecff', '#8fc1f0', '#4a86c8'], ['#dff0c2', '#8fbf7a', '#3d7350'], ['#e8fbff', '#8edcea', '#3fa6cf'],
  ['#ffcf9a', '#e0787a', '#43345f'],
]

/** 场景插画的 SVG 源码；attrs 决定嵌入别的画面时的位置与尺寸 */
function sceneSvg(item: Pick<MediaItem, 'contentKey'> & { scene: number }, attrs = ''): string {
  const rand = rng(Number(item.contentKey.slice(5)) * 7919 + 13)
  const { kind, dusk } = SCENES[item.scene]
  const [low, mid, high] = SKIES[dusk]
  const W = 480
  const H = 320
  const horizon = 170 + rand() * 50
  const ridge = (base: number, amp: number) => {
    let d = `M0 ${H} L0 ${base}`
    for (let x = 0; x <= W; x += 40) d += ` L${x} ${(base - rand() * amp).toFixed(0)}`
    return `${d} L${W} ${H} Z`
  }
  const layers: string[] = []
  const sunX = 80 + rand() * 320
  layers.push(`<circle cx="${sunX}" cy="${horizon - 30 - rand() * 60}" r="${kind === 'city' && dusk === 1 ? 13 : 26}" fill="#fff" opacity=".85"/>`)
  if (kind === 'sea') {
    layers.push(`<rect y="${horizon}" width="${W}" height="${H}" fill="${high}" opacity=".85"/>`)
    for (let i = 0; i < 9; i++) {
      const w = 20 + i * 9
      layers.push(`<rect x="${sunX - w / 2 + rand() * 12}" y="${horizon + 8 + i * 9}" width="${w}" height="2.5" rx="1" fill="#fff" opacity="${0.55 - i * 0.05}"/>`)
    }
    layers.push(`<path d="M0 ${H} L0 ${H - 34} Q${W / 2} ${H - 64 - rand() * 20} ${W} ${H - 22} L${W} ${H} Z" fill="#e9cfa6"/>`)
  } else if (kind === 'city') {
    for (let x = -10; x < W; ) {
      const w = 26 + rand() * 34
      const h = 60 + rand() * 130
      layers.push(`<rect x="${x}" y="${H - 40 - h}" width="${w}" height="${h + 40}" fill="#141a30" opacity="${0.75 + rand() * 0.25}"/>`)
      for (let wy = H - 30 - h; wy < H - 50; wy += 13)
        for (let wx = x + 5; wx < x + w - 6; wx += 9)
          if (rand() < 0.42) layers.push(`<rect x="${wx}" y="${wy}" width="4" height="6" fill="#ffd98a" opacity="${0.5 + rand() * 0.5}"/>`)
      x += w + 2
    }
  } else if (kind === 'forest') {
    layers.push(`<path d="${ridge(horizon, 50)}" fill="#5f9a6b"/>`)
    for (let i = 0; i < 16; i++) {
      const x = rand() * W
      const h = 90 + rand() * 110
      layers.push(`<path d="M${x} ${H - h} L${x + 30} ${H} L${x - 30} ${H} Z" fill="#1f4a35" opacity="${0.65 + rand() * 0.35}"/>`)
    }
  } else {
    const tones = kind === 'snow' ? ['#eef5fc', '#cddff0', '#8aa9c6'] : ['#86a7a8', '#577f7e', '#2e5552']
    tones.forEach((c, i) => layers.push(`<path d="${ridge(horizon + i * 42, 90 - i * 24)}" fill="${c}"/>`))
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" ${attrs}><defs><linearGradient id="s" x1="0" y1="1" x2="0" y2="0"><stop offset=".3" stop-color="${low}"/><stop offset=".6" stop-color="${mid}"/><stop offset="1" stop-color="${high}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#s)"/>${layers.join('')}</svg>`
}
const drawScene = (item: Parameters<typeof sceneSvg>[0]) => `data:image/svg+xml,${encodeURIComponent(sceneSvg(item))}`

// ---------------------------------------------------------------- 演示人脸

interface DemoFace extends FaceSample {
  /** 画的是谁；与 personId 不一致就是误合或误分，留给拆分与合并演示 */
  look: number
  personId: number
}

const REFERENCE = 'D:\\示例媒体\\参考照片.jpg'
/** 演示里画成男性的几位 */
const MALE = new Set([2, 5, 7])
const newFace = (look: number) => look === LOOKS - 1
const actorLook = new Map(['林知夏', '周以宁', '陈叙', '沈清和', '顾南星', '陆行'].map((name, look) => [name, look]))
/** 人物编号 → 名字；前几位已命名，其余留给起名演示 */
const personNames = new Map<number, string>()
/** 曾用名 → 并入的人物编号，合并时记下 */
const aliases = new Map<string, number>()
/** 人物编号 → 手动指定的封面 */
const covers = new Map<number, number>()
/** 已按新规则重评过本地封面的人物；其余仍按旧规则取检测置信度最高的 */
const reratedCovers = new Set<number>()
/** 人物编号 → 联网头像；路径固定、每次重取只换编号，与后端覆盖同一个文件一致 */
const webAvatars = new Map<number, { faceId: number; look: number }>()
let nextAvatar = 90000
const personRatings = new Map([[1, 5], [2, 4], [41, 3], [44, 5]])
type DemoProfile = PersonProfile & { profileLocked: boolean }
const NO_PROFILE: DemoProfile = { birthYear: null, heightCm: null, weightKg: null, bustCm: null, waistCm: null, hipCm: null, cup: '', profileNote: '', profileTags: [], profileLocked: false }
const profile = (birthYear: number, heightCm: number, [bustCm, waistCm, hipCm]: number[], cup: string, profileNote: string): PersonProfile =>
  ({ birthYear, heightCm, bustCm, waistCm, hipCm, cup, profileNote })
/** 联网能查到的演示档案，全部虚构；不在表里的查不到 */
const WEB_PROFILES: Record<string, PersonProfile> = {
  林知夏: profile(1999, 160, [88, 58, 86], 'E', '2019年出道，擅长悬疑与文艺题材。'),
  周以宁: profile(1996, 168, [84, 60, 88], 'C', '2017年出道，舞台剧演员出身。'),
  沈清和: profile(2001, 157, [82, 57, 84], 'B', '2021年出道。'),
  '山本玲奈-白咲碧': profile(1994, 163, [92, 60, 90], 'G', '2015年出道，2023年改名后继续活动。'),
  白崎葵: profile(1994, 163, [92, 60, 90], 'G', '曾用名山本玲奈、白咲碧。'),
  苏晚晴: profile(1998, 171, [86, 61, 89], 'D', '2018年出道。'),
}
const profiles = new Map<number, DemoProfile>([
  [1, { ...WEB_PROFILES.林知夏, weightKg: 45, profileTags: ['高颜值', '娇小', '甜美'], profileLocked: false }],
  [2, { ...NO_PROFILE, profileTags: ['短发', '知性'] }],
  [44, { ...WEB_PROFILES.苏晚晴, weightKg: 52, profileTags: ['高挑', '高颜值', '长发', '气质'], profileNote: '人工核对过的备注。', profileLocked: true }],
])
/** 搜到过的备选头像画的是谁：图片 → 外貌与头像编号，选定时据此落库 */
const offered = new Map<string, { faceId: number; look: number }>()
/** 移除人物时记下的非演员目录名，建档时跳过；清空人脸库后仍保留 */
const ignoredDirs = new Set<string>()
/** 同一个人以不同艺名分成了几位，留给「查同人」演示：外貌 → 人物编号 */
const STAGE_IDS = new Map([[8, [41, 42, 42, 41, 45]], [10, [43, 44, 43]]])
const NAMED: Array<[number, string]> = [
  [1, '林知夏'], [2, '周以宁'], [3, '陈叙'], [5, '顾南星'], [41, '山本玲奈-白咲碧'], [42, '白崎葵'], [45, '葵月'], [43, '程雨薇-苏晚晴'], [44, '苏晚晴'],
]
/** 演示的相似度；proof 为联网能查到的说明 */
const LOOKALIKES = [
  { a: 41, b: 42, sim: 0.54, proof: '白崎葵，曾用名山本玲奈、白咲碧，2023 年改名后继续活动。' },
  { a: 43, b: 44, sim: 0.47, proof: '' },
  { a: 42, b: 45, sim: 0.45, proof: '' },
]
let faces = buildFaces()
let nextPerson = 100

function buildFaces(named = NAMED): DemoFace[] {
  const list: DemoFace[] = []
  library.forEach((item, i) => {
    const rand = rng(i * 97 + 3)
    // 演员资料还没补全的影片，同样能认出是谁
    const film = ALL_FILMS.find((f) => f.title === item.title)
    const looks = new Set((film?.actor.split('、') ?? []).map((name) => actorLook.get(name)!))
    if (rand() < (film ? 0.2 : 0.55)) looks.add(Math.floor(rand() ** 1.5 * LOOKS))
    for (const look of looks) {
      const shots = item.fileType === 'video' ? 1 + Math.floor(rand() * 4) : 1
      for (let shot = 0; shot < shots; shot++) {
        const faceId = list.length + 1
        const slip = rand()
        // 林知夏的一部分脸被单独分成了一组，另有少量脸误合到别人名下
        const stage = STAGE_IDS.get(look)
        const personId = look === 0 && slip < 0.22 ? 31 : slip > 0.96 ? 1 : stage ? stage[i % stage.length] : look + 1
        list.push({
          faceId, look, personId,
          contentKey: item.contentKey,
          fullPath: item.fullPath,
          name: item.name,
          frameSec: item.fileType === 'video' ? Math.round((item.duration ?? 60) * (0.05 + 0.9 * (shot + rand()) / shots)) : 0,
          detScore: 0.62 + rand() * 0.35,
          quality: 0.24 + rng(faceId * 17 + 5)() * 0.7,
          gender: MALE.has(look) ? 1 : 0,
          thumbPath: `demo-face/${look}/${faceId}`,
        })
      }
    }
  })
  for (const { personId } of list) personNames.set(personId, '')
  named.forEach(([id, name]) => personNames.set(id, name))
  return list
}

/** 最后一位在「扫描人脸」之后才出现。 */
let scanned = false
const visibleFaces = (roots?: string[] | null) => {
  const scope = new Set(library.filter((i) => inRoots(i, roots)).map((i) => i.contentKey))
  return faces.filter((f) => (scanned || !newFace(f.look)) && scope.has(f.contentKey))
}
/** 人物的全部作品：认出人脸的，加上演员字段里写着现名或曾用名的 */
function personWorks(personId: number, roots?: string[] | null) {
  const keys = new Set(visibleFaces(roots).filter((f) => f.personId === personId).map((f) => f.contentKey))
  const name = personNames.get(personId)
  const names = new Set(name ? [name, ...[...aliases].filter(([, id]) => id === personId).map(([alias]) => alias)] : [])
  return library.filter((i) => keys.has(i.contentKey) || (names.size > 0 && inRoots(i, roots) && splitActors(i.actor).some((actor) => names.has(actor))))
}
const clearest = (a: DemoFace, b: DemoFace) => (b.quality ?? 0) - (a.quality ?? 0) || a.faceId - b.faceId
const localCover = (personId: number, list: DemoFace[]) =>
  [...list].sort(reratedCovers.has(personId) ? clearest : (a, b) => b.detScore - a.detScore || a.faceId - b.faceId)[0]
const moveFaces = (match: (face: DemoFace) => boolean, personId: number) => {
  const moved = faces.filter((f) => f.personId !== personId && match(f)).length
  faces = faces.map((f) => (match(f) ? { ...f, personId } : f))
  return moved
}

/** 把名字写进这个人物的文件：只填空白或仍是旧名字的。 */
function syncActor(personId: number, name: string, old: string) {
  const keys = new Set(visibleFaces().filter((f) => f.personId === personId).map((f) => f.contentKey))
  library = library.map((i) => (keys.has(i.contentKey) && !i.manualLocked && (!i.actor || i.actor === old) ? { ...i, actor: name } : i))
}

/** 移除人物的全部记录；名下若还有样本，由调用方先删掉。 */
function dropPerson(personId: number) {
  personNames.delete(personId)
  covers.delete(personId)
  reratedCovers.delete(personId)
  webAvatars.delete(personId)
  personRatings.delete(personId)
  profiles.delete(personId)
  for (const [alias, id] of aliases) if (id === personId) aliases.delete(alias)
}

/** 抽出过的候选人脸画的是谁：编号 → 外貌与头像编号，提交时据此落库 */
const extracted = new Map<string, { look: number; shot: number }>()

/** 从一个画面里找出人脸：多数是片中演员，偶尔有别人入镜，也有空镜头。 */
function pickFaces(path: string, looks: number[], sec: number): ManualFaceCandidate[] {
  const seed = [...path].reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) | 0, Math.round(sec * 10))
  const rand = rng(seed)
  if (rand() < 0.25) return []
  const seen = new Set([looks[Math.floor(rand() * looks.length)], ...(rand() < 0.3 ? [Math.floor(rand() * (LOOKS - 1))] : [])])
  return [...seen].map((look, i) => {
    const id = `${(seed >>> 0).toString(16)}-${i}`
    const shot = 100000 + ((seed >>> 0) % 800000) + i
    extracted.set(id, { look, shot })
    const [x, y, size] = [120 + i * 420, 80 + rand() * 60, 160 + rand() * 120]
    return {
      id, frameSec: sec, bbox: [x, y, x + size, y + size], detScore: 0.6 + rand() * 0.38, quality: 0.2 + rand() * 0.7,
      gender: rand() < 0.1 ? null : Number(MALE.has(look)), dataUrl: drawPortrait(look, shot), vecB64: 'ZGVtbw==',
    }
  })
}

/** 按所在文件的演员字段投票；允许联网时，才用番号查到的演员补充。 */
function namePersons(allowWeb: boolean) {
  const unnamed = [...new Set(visibleFaces().map((f) => f.personId))].filter((id) => !personNames.get(id))
  const picks = unnamed.map((personId) => {
    const own = visibleFaces().filter((f) => f.personId === personId)
    const items = library.filter((i) => own.some((f) => f.contentKey === i.contentKey))
    const known = items.flatMap((i) => i.actor.split('、'))
    const online = allowWeb ? items.filter((i) => i.code).flatMap((i) => ALL_FILMS.find((f) => f.title === i.title)?.actor.split('、') ?? []) : []
    const votes = known.some((name) => actorLook.has(name)) ? known : online
    return { personId, name: votes.find((name) => actorLook.get(name) === own[0].look) }
  })
  let named = 0
  for (const { personId, name } of picks) {
    if (!name) continue
    personNames.set(personId, name)
    syncActor(personId, name, '')
    named++
  }
  return { named, skipped: unnamed.length - named, totalUnnamed: unnamed.length }
}

async function runAutoName(allowWeb: boolean, say: (message: string) => void) {
  say('统计人物信息')
  await wait(900)
  if (cancelFlag) return { ok: false, summary: '已取消自动命名（保留已完成部分）。', named: 0, skipped: 0, totalUnnamed: 0 }
  const stats = namePersons(allowWeb)
  return { ok: true, summary: `自动命名完成：未命名人物 ${stats.totalUnnamed} 个，命名 ${stats.named} 个，依据不足跳过 ${stats.skipped} 个。`, ...stats }
}

/** 只处理已命名的人物；与引擎一致，只接受女性正脸，所以男性人物会找不到。 */
async function runAvatars({ personIds, overwrite = false }: AiTask, say: (message: string) => void) {
  if (!hasSearchKey()) return { ok: false, summary: avatarKeyError, error: avatarKeyError }
  const shown = visibleFaces()
  const people = [...personNames].filter(([id, name]) => name && shown.some((f) => f.personId === id) && (!personIds?.length || personIds.includes(id)))
    .sort(([a], [b]) => a - b)
  const todo = people.filter(([id]) => overwrite || !covers.has(id))
  const failures: Array<[string, string]> = []
  let updated = 0
  for (const [i, [id, name]] of todo.entries()) {
    say(`联网获取头像 ${i + 1}/${todo.length}：${name}`)
    await wait(900)
    if (cancelFlag) break
    const look = actorLook.get(name) ?? shown.find((f) => f.personId === id)!.look
    if (MALE.has(look)) {
      failures.push([name, '搜索结果中没有可确认为本人的清晰正脸'])
      continue
    }
    const faceId = nextAvatar++
    webAvatars.set(id, { faceId, look })
    covers.set(id, faceId)
    updated++
  }
  const total = people.length
  const skipped = total - todo.length
  const left = todo.length - updated - failures.length
  return {
    ok: !cancelFlag, total, updated, skipped, failed: failures.length, failures,
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '头像获取完成'}：共 ${total} 位，更新头像 ${updated} 位，已有头像跳过 ${skipped} 位，未找到合适头像 ${failures.length} 位${left ? `，未处理 ${left} 位` : ''}。`,
  }
}

/** 与引擎一致：锁定的始终跳过；不覆盖时跳过已有身高或 Cup 的，其余只补空缺。 */
async function runProfiles({ personIds, overwrite = false }: AiTask, say: (message: string) => void) {
  const keyError = '未配置 Serper / Tavily API Key，无法联网补全档案'
  if (!hasSearchKey()) return { ok: false, summary: `档案补全失败：${keyError}`, error: keyError }
  const people = [...personNames].filter(([id, name]) => name && (!personIds?.length || personIds.includes(id))).sort(([a], [b]) => a - b)
  const todo = people.filter(([id]) => {
    const now = profiles.get(id)
    return !now?.profileLocked && (overwrite || !(now?.heightCm || now?.cup))
  })
  const failures: Array<[string, string]> = []
  let updated = 0
  for (const [i, [id, name]] of todo.entries()) {
    say(`联网补全档案 ${i + 1}/${todo.length}：${name}`)
    await wait(600)
    if (cancelFlag) break
    const found = WEB_PROFILES[name]
    if (!found) {
      failures.push([name, '搜索结果中没有确实提到该演员的资料'])
      continue
    }
    const now = profiles.get(id) ?? NO_PROFILE
    const kept = overwrite ? {} : Object.fromEntries(Object.entries(now).filter(([, value]) => value))
    profiles.set(id, { ...now, ...found, ...kept })
    updated++
  }
  const total = people.length
  const skipped = total - todo.length
  const left = todo.length - updated - failures.length
  return {
    ok: !cancelFlag, total, updated, skipped, failed: failures.length, failures,
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '档案补全完成'}：共 ${total} 位，补全 ${updated} 位，已有档案或已锁定跳过 ${skipped} 位，未找到可用资料 ${failures.length} 位${left ? `，未处理 ${left} 位` : ''}。`,
  }
}

/** 重评本地封面：手动指定与联网获取的封面都已锁定，不参与。 */
async function runRefreshCovers(say: (message: string) => void) {
  const shown = visibleFaces()
  const people = [...new Set(shown.map((f) => f.personId))]
  const todo = people.filter((id) => !covers.has(id))
  let updated = 0
  for (const [i, id] of todo.entries()) {
    const list = shown.filter((f) => f.personId === id)
    say(`重评本地封面 ${i + 1}/${todo.length}：${personNames.get(id) || `未命名 #${id}`}`)
    await wait(120)
    if (cancelFlag) break
    const before = localCover(id, list)
    reratedCovers.add(id)
    updated += Number(localCover(id, list) !== before)
  }
  return {
    ok: !cancelFlag, updated, totalPersons: people.length,
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '本地封面重评完成'}：共 ${people.length} 位，更换 ${updated} 位，已锁定跳过 ${people.length - todo.length} 位。`,
  }
}

/** 找出疑似同一人的已命名人物；合并过的已经不在人物列表里，自然不再出现。 */
async function runDuplicates({ minSim = DUPLICATE_SIM, allowWeb }: AiTask, say: (message: string) => void) {
  const people = new Map((await mockApi.facePersons(null)).filter((p) => p.name).map((p) => [p.personId, p]))
  say(`比对已命名人物：${people.size} 位`)
  await wait(900)
  const online = allowWeb === true && hasSearchKey()
  const brief = (id: number): DuplicatePersonSummary | undefined => {
    const p = people.get(id)
    return p && { personId: id, name: p.name, coverFaceId: p.coverFaceId, mediaCount: p.fileCount, faceCount: p.faceCount }
  }
  const parts = (name: string) => name.split('-')
  const duplicatePairs: DuplicatePersonPair[] = []
  let checked = 0
  for (const { a, b, sim, proof } of LOOKALIKES) {
    const [personA, personB] = [brief(a), brief(b)]
    if (!personA || !personB) continue
    const shared = parts(personA.name).find((part) => parts(personB.name).includes(part))
    if (sim < minSim && !shared) continue
    const web = online && !cancelFlag
    if (web) {
      say(`联网核实 ${++checked}：${parts(personA.name)[0]} / ${parts(personB.name)[0]}`)
      await wait(700)
    }
    const confirmed = web && !!proof
    const target = [personA, personB].sort((x, y) => y.mediaCount - x.mediaCount || parts(x.name).length - parts(y.name).length)[0]
    duplicatePairs.push({
      personA, personB, faceSim: sim, nameOverlap: !!shared,
      webVerdict: confirmed ? 'confirmed' : web ? 'unknown' : 'unchecked',
      webEvidence: confirmed ? proof : web ? '搜索结果未同时提到两个名字' : '',
      suggestedTargetId: target.personId, suggestedName: target.name,
      aliases: confirmed || shared ? [...new Set([...parts(personA.name), ...parts(personB.name)])] : [],
      confidence: confirmed || shared || sim >= 0.52 ? 'high' : sim >= 0.44 ? 'medium' : 'low',
      reason: [`人脸相似度 ${sim.toFixed(2)}`, shared && `名字片段相同（${shared}）`, confirmed && '联网资料显示为同一人'].filter(Boolean).join('；'),
    })
  }
  const count = (level: string) => duplicatePairs.filter((p) => p.confidence === level).length
  return {
    ok: !cancelFlag, duplicatePairs,
    summary: `${cancelFlag ? '已取消（保留已得出的候选）' : '疑似同人排查完成'}：已命名人物 ${people.size} 位，疑似同人 ${duplicatePairs.length} 对（高 ${count('high')}、中 ${count('medium')}、低 ${count('low')}）${checked ? `，联网核实 ${checked} 对` : ''}。`,
  }
}

const CONFIDENCES = ['high', 'medium', 'low']

/** 以帧搜番的演示结果：番号、百分制相似度、命中时间点 */
const AVSCAN_MATCHES: Array<[string, number, string]> = [
  ['SSIS-698', 95.4, '00:12:34'], ['DEMO-812', 88.2, '01:34:10'], ['DEMO-377', 76.1, '00:47:05'], ['DEMO-129', 71.3, '02:03:51'],
]

/** 各种结果都能遇到：明确番号、联网候选、未定位与读取失败。 */
function identifyOne(item: MediaItem & { scene: number }, allowWeb: boolean, useAvscan: boolean): IdentifyItem {
  const n = Number(item.contentKey.slice(5))
  const roll = rng(n * 41 + 5)()
  const base: IdentifyItem = {
    contentKey: item.contentKey, path: item.fullPath, name: item.name, detectedActors: [], visualSummary: '', ocrCode: '',
    candidates: [], bestGuess: '', status: 'unresolved',
  }
  if (!item.code && roll < 0.1) return { ...base, contentKey: '', status: 'failed', error: '无法读取视频画面' }
  const ids = new Set(visibleFaces().filter((f) => f.contentKey === item.contentKey).map((f) => f.personId))
  const seen = { ...base, detectedActors: [...ids].map((id) => personNames.get(id)!).filter(Boolean), visualSummary: SCENES[item.scene].caption }
  const guess = (at: number, code: string, reason: string, confidence: string): IdentifyCandidate => {
    const film = FILMS[at % FILMS.length]
    return { code, title: film.title, actor: film.actor, confidence, reason, plotHint: film.plot }
  }
  // 与引擎一致：无番号视频先用 AVScan，命中后不再认脸与分析画面；没有搜索 Key 时补不了片名与演员
  if (allowWeb && useAvscan && !item.code && n % 3) {
    const reason = `AVScan 多帧识图命中（${1 + (n % 3)}/4 帧，相似度 ${(95.4 - (n % 7)).toFixed(1)}%）`
    const found = guess(n, `DEMO-${600 + n}`, reason, CONFIDENCES[2 - (n % 3)])
    return { ...base, status: 'candidates', candidates: [{ ...found, ...(!hasSearchKey() && { title: '', actor: '', plotHint: '' }), source: 'avscan' }] }
  }
  if (item.code || roll < 0.3) {
    const at = item.code ? FILMS.findIndex((f) => f.title === item.title) : n
    const code = item.code || `DEMO-${600 + n}`
    const reason = item.code ? '文件名中含有该番号' : '画面或水印中直接读出该番号'
    return { ...seen, ocrCode: item.code ? '' : code, status: 'matched', candidates: [guess(at, code, reason, 'high')] }
  }
  if (!allowWeb || !hasSearchKey() || roll > 0.85) return roll > 0.7 ? { ...base, status: 'unresolved' } : seen
  return {
    ...seen, status: 'candidates', ocrTitle: roll < 0.5 ? FILMS[n % FILMS.length].title : '',
    candidates: Array.from({ length: 1 + (n % 3) }, (_, i) => {
      const found = guess(n + i, `DEMO-${600 + n + i}`, ['演员与画面片名都吻合', '演员吻合，场景相近', '仅关键词相近'][i], CONFIDENCES[i])
      return i === 2 ? { ...found, title: '', plotHint: '' } : found
    }),
  }
}

/** 与后端一致：只处理剧情、视觉与 NFO 来源；同一标签还有其它来源时，那些来源原样保留。 */
async function runNormalizeTags(roots: string[] | null | undefined, say: (message: string) => void) {
  say('清洗标签')
  await wait(600)
  if (cancelFlag) return { ok: false, summary: '标签清洗已取消，未作任何改动。' }
  let scanned = 0
  let renamed = 0
  let removed = 0
  let filesUpdated = 0
  library = library.map((item) => {
    if (!inRoots(item, roots)) return item
    const next = { ...item, tags: [] as string[], tagSources: {} as MediaItem['tagSources'] }
    let changed = false
    for (const tag of item.tags) {
      for (const source of item.tagSources[tag]) {
        const old = source in OLD_TAGS
        if (old) scanned++
        if (old && VAGUE_TAGS.includes(tag)) removed++
        else {
          const name = (old && TAG_SYNONYMS[tag]) || tag
          put(next, source, [name])
          if (name === tag) continue
          renamed++
        }
        changed = true
      }
    }
    if (!changed) return item
    filesUpdated++
    return next
  })
  return {
    ok: true, scanned, renamed, removed, filesUpdated,
    summary: filesUpdated
      ? `标签清洗完成：检查 ${scanned} 条，归一 ${renamed} 条，删除空泛词 ${removed} 条，更新 ${filesUpdated} 个文件。手动标签与向量自动标签未改动。`
      : '没有需要清洗的标签。',
  }
}

async function runIdentify(targets: Array<MediaItem & { scene: number }>, allowWeb: boolean, useAvscan: boolean, say: (message: string) => void) {
  if (!targets.length) return { ok: false, summary: '任务范围内没有视频文件' }
  if (targets.length > IDENTIFY_LIMIT) return { ok: false, summary: `智能反查单次最多 ${IDENTIFY_LIMIT} 个视频，请缩小范围或分批反查` }
  const identifyItems: IdentifyItem[] = []
  for (const [i, item] of targets.entries()) {
    if (cancelFlag) break
    say(`智能识别 ${i + 1}/${targets.length}：${item.name}`)
    await wait(350)
    identifyItems.push(identifyOne(item, allowWeb, useAvscan))
  }
  const count = (status: string) => identifyItems.filter((i) => i.status === status).length
  return {
    ok: !cancelFlag,
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '智能识别结束'}：共 ${targets.length} 个，读到明确番号 ${count('matched')} 个，联网得到候选 ${count('candidates')} 个，未定位番号 ${count('unresolved')} 个，失败 ${count('failed')} 个。`,
    identifyItems,
  }
}

/** 有番号的一半能在网上找到，其余由本地听写；两种方式都关掉时后端会拒绝。 */
async function runSubtitles(targets: MediaItem[], task: AiTask, say: (message: string) => void) {
  const { allowWeb = true, localWhisper = true, translateZh = true, overwrite = false } = task
  if (!allowWeb && !localWhisper) return { ok: false, summary: '请至少启用联网搜索或本地 Whisper 生成字幕' }
  if (!targets.length) return { ok: false, summary: '任务范围内没有视频文件' }
  const count = { webFound: 0, generated: 0, skipped: 0, failed: 0 }
  const subtitlePaths: string[] = []
  for (const [i, item] of targets.entries()) {
    if (cancelFlag) break
    say(`处理字幕 ${i + 1}/${targets.length}：${item.name}`)
    if (subtitled.has(item.contentKey) && !overwrite) {
      await wait(20)
      count.skipped++
      continue
    }
    await wait(700)
    if (cancelFlag) break
    const online = allowWeb && hasSearchKey() && !!item.code && Number(item.contentKey.slice(5)) % 2 === 0
    if (missingPaths.has(item.fullPath) || (!online && !localWhisper)) {
      count.failed++
      continue
    }
    count[online ? 'webFound' : 'generated']++
    subtitled.set(item.contentKey, online || translateZh ? '.zh.srt' : '.ja.srt')
    item.subtitleStatus = 'external'
    subtitlePaths.push(subtitlePath(item))
  }
  return {
    ok: !cancelFlag, total: targets.length, ...count, subtitlePaths: subtitlePaths.slice(0, 50),
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '字幕处理完成'}：共 ${targets.length} 部，联网找到 ${count.webFound} 部，本地生成 ${count.generated} 部，已有字幕跳过 ${count.skipped} 部，失败 ${count.failed} 部。`,
  }
}

/** 与后端一致：只补缺少的年份，跳过人工锁定的；依次取本地 NFO、历史缓存，允许联网时再按番号补查。 */
async function runBackfillYears(targets: MediaItem[], allowWeb: boolean, say: (message: string) => void) {
  if (!targets.length) return { ok: false, summary: '任务范围内没有视频文件' }
  const count = { updated: 0, nfoFilled: 0, cacheFilled: 0, webFilled: 0, skipped: 0, failed: 0 }
  for (const [i, item] of targets.entries()) {
    if (cancelFlag) break
    say(`${i + 1}/${targets.length} ${item.name}`)
    const source = item.releaseYear || item.manualLocked || !item.code ? null
      : Object.values(item.tagSources).some((s) => s.includes('nfo')) ? 'nfoFilled'
        : item.webStatus === 'found' ? 'cacheFilled'
          : allowWeb && hasSearchKey() ? 'webFilled' : null
    await wait(source === 'webFilled' ? 400 : 10)
    if (!source) {
      count.skipped++
      continue
    }
    item.releaseYear = 2020 + (Number(item.contentKey.slice(5)) % 6)
    count[source]++
    count.updated++
  }
  return {
    ok: !cancelFlag, total: targets.length, ...count,
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '发行年份补全完成'}：共 ${targets.length} 部，补上 ${count.updated} 部（本地 NFO ${count.nfoFilled}，历史缓存 ${count.cacheFilled}，联网 ${count.webFilled}），跳过 ${count.skipped} 部，失败 ${count.failed} 部。`,
  }
}

/** 与引擎一致：没勾选检测的内封与硬字幕保留以前的记录；码制只补未知的，overwrite 时重新判断，人工锁定的不改。 */
async function runScanAttributes(targets: MediaItem[], { checkEmbedded = true, checkHardsub = false, overwrite = false }: AiTask, say: (message: string) => void) {
  if (!targets.length) return { ok: false, summary: '任务范围内没有视频文件' }
  const count = { updated: 0, hasSubtitle: 0, noSubtitle: 0, censored: 0, uncensored: 0, unknownMosaic: 0, skipped: 0, failed: 0 }
  for (const [i, item] of targets.entries()) {
    if (cancelFlag) break
    say(`${i + 1}/${targets.length} ${item.name}`)
    await wait(checkHardsub ? 60 : 10)
    if (missingPaths.has(item.fullPath)) {
      count.failed++
      continue
    }
    const seed = Number(item.contentKey.slice(5))
    const known = item.subtitleStatus === 'embedded' || item.subtitleStatus === 'hardsub' ? item.subtitleStatus : null
    const subtitleStatus = subtitled.has(item.contentKey) ? 'external'
      : known ?? (checkEmbedded && seed % 3 === 0 ? 'embedded' : checkHardsub && seed % 3 === 1 ? 'hardsub' : 'none')
    const mosaicStatus = item.manualLocked || (item.mosaicStatus && !overwrite) ? item.mosaicStatus ?? ''
      : (['uncensored', 'censored', 'censored', ''] as const)[seed % 4]
    count[item.subtitleStatus === subtitleStatus && (item.mosaicStatus ?? '') === mosaicStatus ? 'skipped' : 'updated']++
    count[subtitleStatus === 'none' ? 'noSubtitle' : 'hasSubtitle']++
    count[mosaicStatus || 'unknownMosaic']++
    Object.assign(item, { subtitleStatus, mosaicStatus })
  }
  return {
    ok: !cancelFlag, total: targets.length, ...count,
    summary: `${cancelFlag ? '已取消（保留已完成部分）：' : ''}共 ${targets.length} 个，更新 ${count.updated} 个；有字幕 ${count.hasSubtitle} / 无字幕 ${count.noSubtitle}，有码 ${count.censored} / 无码 ${count.uncensored} / 未知 ${count.unknownMosaic}；跳过 ${count.skipped} 个，失败 ${count.failed} 个`,
  }
}

/** 本地音画生成的演示剧情：按场景拼出三段，长度与引擎一致（150 字以上），标签不少于 5 个。 */
function localPlot(item: MediaItem & { scene: number }) {
  const s = SCENES[item.scene]
  const plot = `影片开场以${s.place}的远景交代环境，${s.caption}一名旅人独自走入画面，对白透露出此行是为了赴一场迟到多年的约定。`
      + `中段镜头转向${s.vlm.join('、')}等细节，旅人与偶遇的当地人结伴同行，两人在交谈中渐渐说起各自的过往，气氛由生疏转为信任。`
      + '结尾回到最初的地点，'
  // 重新生成时换一个结尾，看得出剧情确实更新了
  const endings = ['约定的对象始终没有出现，旅人留下一封信后离开，画面在安静的环境声中淡出。', '约定的人终于赶到，两人并肩看着远处，画面在重逢的对白声中淡出。']
  return {
    plot: plot + endings[Number(item.plotSummary === plot + endings[0])],
    tags: [...new Set([...s.vlm, ...s.auto])],
  }
}

/** 识别过人脸的文件；清空人脸库后可以重新识别 */
const recognized = new Set(library.map((i) => i.contentKey))

/** 识别还没处理过的文件，返回新增的人脸。 */
function recognize(items: MediaItem[], femaleOnly: boolean): DemoFace[] {
  const fresh = new Set(items.map((i) => i.contentKey).filter((key) => !recognized.has(key)))
  if (!fresh.size) return []
  const names = new Map(personNames)
  const added = buildFaces([]).filter((f) => fresh.has(f.contentKey) && (!femaleOnly || f.gender !== 1))
  // buildFaces 会重置名字，还原已有的
  names.forEach((name, id) => personNames.set(id, name))
  fresh.forEach((key) => recognized.add(key))
  faces = [...faces, ...added]
  return added
}

/** 演员建档：每位演员取几部代表作，归入以其命名的人物；不改动媒体资料。 */
async function runEnroll(task: AiTask, say: (message: string) => void) {
  const want = task.samplesPerActor ?? 3
  if (want < 1) throw new Error('每位演员至少需要一个样本')
  const known = (task.actorRoot ? [...actorLook.keys()]
    : [...new Set(library.map((i) => i.actor).filter((actor) => actorLook.has(actor)))]).filter((name) => !ignoredDirs.has(name))
  let enrolled = 0
  let skipped = 0
  let failed = 0
  let added = 0
  for (const [i, name] of known.entries()) {
    if (cancelFlag) break
    say(`演员建档 ${i + 1}/${known.length}：${name}`)
    await wait(600)
    const look = actorLook.get(name)!
    const named = [...personNames].find(([, n]) => n === name)?.[0]
    if (named !== undefined && faces.filter((f) => f.personId === named).length >= want) {
      skipped++
      continue
    }
    const works = library.filter((i) => ALL_FILMS.find((f) => f.title === i.title)?.actor.split('、').includes(name))
    recognize(works.slice(0, want), task.femaleOnly ?? true)
    const samples = faces.filter((f) => f.look === look && !personNames.get(f.personId)).sort(clearest).slice(0, want)
    if (!samples.length) {
      failed++
      continue
    }
    const personId = named ?? nextPerson++
    personNames.set(personId, name)
    const ids = new Set(samples.map((f) => f.faceId))
    added += moveFaces((f) => ids.has(f.faceId), personId)
    enrolled++
  }
  return {
    ok: !cancelFlag,
    summary: `${cancelFlag ? '已取消（保留已完成部分）' : '演员建档完成'}：共 ${known.length} 位，本次建档 ${enrolled} 位，已有样本跳过 ${skipped} 位，新增人脸 ${added} 张${failed ? `，未取得可用人脸 ${failed} 位` : ''}。`,
  }
}

async function runFaceTask(task: AiTask, say: (message: string) => void) {
  // 与后端一致：缺省跳过演员字段已有内容的文件
  const unnamedOnly = task.unnamedOnly ?? true
  const all = task.kind === 'face_scan' ? library.filter((i) => inRoots(i, task.roots)) : []
  const targets = all.filter((i) => !unnamedOnly || !i.actor.trim())
  for (let at = 0; at < targets.length; at += 6) {
    if (cancelFlag) return { ok: false, summary: '已取消（保留已完成部分）。' }
    say(`识别人脸 ${at + 1}/${targets.length}：${targets[at].name}`)
    await wait(70)
  }
  say('正在归类人物')
  await wait(900)
  if (cancelFlag) return { ok: false, summary: '已取消，人物归类未改动。' }
  const before = visibleFaces().length
  if (task.kind === 'face_scan') {
    scanned = true
    // 清空后重扫才会用上新的性别选项，已扫描过的文件会跳过
    recognize(targets, task.femaleOnly ?? true)
  }
  // 已命名的人物不动，只吸收足够相近的未命名人脸
  const moved = task.kind === 'face_recluster' && (task.clusterThreshold ?? 0.48) <= 0.5
    ? moveFaces((f) => f.look === 0 && !personNames.get(f.personId), 1) : 0
  const people = new Set(visibleFaces().map((f) => f.personId)).size
  const auto = task.kind === 'face_scan' && task.autoName ? namePersons(false) : null
  return {
    ok: true,
    summary: task.kind === 'face_scan'
      ? `人脸识别完成：扫描 ${targets.length} 个文件，${all.length > targets.length ? `已有演员跳过 ${all.length - targets.length} 个，` : ''}新增 ${visibleFaces().length - before} 张人脸，现有人物 ${people} 个。${auto ? `自动命名 ${auto.named} 个。` : ''}`
      : `归类完成：调整 ${moved} 张人脸，现有人物 ${people} 个。`,
  }
}

// ---------------------------------------------------------------- 演示 API

/** 已生成过预览的路径，再次读取走缓存 */
const previewed = new Set<string>()
const PREVIEW_EDGE = 1920
const listeners = new Set<Parameters<Api['onProgress']>[0]>()
let cancelFlag = false

const edit = (keys: string[], fn: (item: MediaItem) => MediaItem) => {
  let changed = 0
  library = library.map((item) => {
    if (!keys.includes(item.contentKey)) return item
    const next = fn(item)
    changed += Number(JSON.stringify(next.tagSources) !== JSON.stringify(item.tagSources))
    return { ...item, ...next }
  })
  return { changed }
}

const dedup = createDedupMock({
  wait,
  say: (message) => listeners.forEach((cb) => cb({ message })),
  begin: () => {
    cancelFlag = false
  },
  cancelled: () => cancelFlag,
  scene: (seed, scene) => drawScene({ contentKey: `demo-${seed}`, scene }),
})

const dropMissing = (match: (item: MediaItem) => boolean) => {
  const before = library.length
  library = library.filter((i) => !match(i))
  return { changed: before - library.length }
}

/** 移入分类库后，媒体库里能看到这些文件 */
function collect(plan: IntakePlanItem) {
  const fileType = planKind(plan)
  if (fileType === 'other') return
  library = [...library, {
    scene: intakeScene(plan), contentKey: `demo-${9000 + plan.id}`, fullPath: `${plan.targetDir}\\${plan.name}`, name: plan.name, fileType,
    code: plan.code ?? '', actor: plan.faceActor ?? '', title: '', caption: '', plotSummary: '', tags: [], tagSources: {}, webStatus: '',
    size: plan.size, mtime: Math.floor(Date.now() / 1000),
  }]
}

/** 画演示画面所需的资料：媒体库里的文件，或待入库的条目 */
function sceneOf(path: string) {
  const plan = intake.find(path)
  return plan ? { scene: intakeScene(plan), contentKey: `demo-${9000 + plan.id}`, name: plan.name } : library.find((i) => i.fullPath === path)
}

const intake = createIntakeMock({
  moved: collect,
  wait,
  say: (message) => listeners.forEach((cb) => cb({ message })),
  begin: () => {
    cancelFlag = false
  },
  cancelled: () => cancelFlag,
})

export const mockApi: Api = {
  ...dedup.api,
  ...intake.api,
  async getConfig() {
    await wait(60)
    return { ...config }
  },
  async saveConfig(next) {
    await wait(120)
    config = { ...next }
    return { ...config }
  },
  async pickFolder() {
    await wait(200)
    return FOLDERS.find((f) => !config.roots.includes(f)) ?? null
  },
  async stats(roots) {
    await wait(80)
    const scoped = library.filter((i) => inRoots(i, roots))
    const noPlot = scoped.filter((i) => i.fileType === 'video' && !i.plotSummary)
    return {
      totalIndexed: scoped.length,
      totalTagged: scoped.filter((i) => i.tags.length).length,
      totalImages: scoped.filter((i) => i.fileType === 'image').length,
      totalVideos: scoped.filter((i) => i.fileType === 'video').length,
      totalTags: new Set(scoped.flatMap((i) => i.tags)).size,
      untaggedCount: scoped.filter((i) => !i.tags.length).length,
      missingPlotCount: noPlot.length,
      codeMissingPlotCount: noPlot.filter((i) => i.code).length,
      dbExists: true,
      dbPath: config.dbPath,
    }
  },
  async tags(roots) {
    await wait(90)
    const found = new Map<string, TagStat>()
    for (const item of library.filter((i) => inRoots(i, roots))) {
      for (const tag of item.tags) {
        const row = found.get(tag) ?? { tag, count: 0, sources: [] }
        row.count++
        row.sources = [...new Set([...row.sources, ...item.tagSources[tag]])]
        found.set(tag, row)
      }
    }
    return [...found.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'))
  },
  async actors(roots) {
    await wait(90)
    const found = new Map<string, ActorStat>()
    for (const item of library.filter((i) => inRoots(i, roots))) {
      for (const actor of new Set(splitActors(item.actor))) found.set(actor, { actor, count: (found.get(actor)?.count ?? 0) + 1 })
    }
    return [...found.values()].sort((a, b) => b.count - a.count || a.actor.localeCompare(b.actor, 'zh-CN'))
  },
  async search(params) {
    await wait(140)
    const hits = sorted(library.filter((i) => matches(i, params)), params)
    const offset = params.offset ?? 0
    return { total: hits.length, items: marked(hits.slice(offset, offset + (params.limit ?? hits.length))) }
  },
  async thumbnail({ fullPath }) {
    await wait(80 + Math.random() * 260)
    if (fullPath === REFERENCE) return drawPortrait(0, 0)
    const item = sceneOf(fullPath)
    if (!item) return dedup.thumbnail(fullPath)
    if (missingPaths.has(fullPath)) return null
    return drawPhoto(item, 360, (attrs) => sceneSvg(item, attrs))
  },
  async mediaPreview(path, kind) {
    const cached = previewed.has(path)
    await wait(cached ? 40 : kind === 'video' ? 900 : 500)
    const item = sceneOf(path)
    if (!item || kind === 'other' || missingPaths.has(path)) throw new Error('请选择有效的媒体文件')
    previewed.add(path)
    if (kind === 'video') {
      const seed = Number(item.contentKey.slice(5))
      const sheet = drawContactSheet(item, (at, attrs) => sceneSvg({ contentKey: `demo-${seed * 9 + at + 1000}`, scene: item.scene }, attrs))
      return { path, kind, ...sheet, frameCount: 9, cached }
    }
    const dataUrl = drawPhoto(item, PREVIEW_EDGE, (attrs) => sceneSvg(item, attrs), true)
    const [width, height] = photoSize(item, PREVIEW_EDGE)
    return { path, kind, dataUrl, width, height, frameCount: 1, cached }
  },
  async checkMediaSubtitles(path) {
    await wait(120)
    const item = library.find((i) => i.fullPath === path)
    const subtitlePaths = item && subtitled.has(item.contentKey) ? [subtitlePath(item)] : []
    return { hasExternal: subtitlePaths.length > 0, subtitlePaths }
  },
  async extractVideoFrame({ path, timestampSec }) {
    await wait(450)
    const item = sceneOf(path)
    if (!item || missingPaths.has(path)) throw new Error('请选择有效的媒体文件')
    if (planKind({ name: path, isDir: false }) !== 'video') throw new Error('请选择有效的视频文件')
    const duration = ('duration' in item && item.duration) || 60
    // 与后端一致：缺省取 10% 处且不超过 30 秒，超出片长时退到结尾之前
    const asked = timestampSec ?? Math.min(duration * 0.1, 30)
    const at = asked >= duration ? Math.max(0, duration - 0.5) : Math.max(0, asked)
    const seed = Number(item.contentKey.slice(5)) * 97 + Math.floor(at)
    return { path, timestampSec: at, duration, ...drawFrame(item, at, (attrs) => sceneSvg({ contentKey: `demo-${seed}`, scene: item.scene }, attrs)) }
  },
  async searchFrameAvscan({ dataUrl, path, limit = 8 }) {
    await wait(900)
    if (dataUrl ? !dataUrl.startsWith('data:image/') : !path) throw new Error('请提供有效的 Base64 图片')
    if (!dataUrl && (!sceneOf(path!) || missingPaths.has(path!))) throw new Error('请选择有效的媒体文件')
    const results = AVSCAN_MATCHES.slice(0, limit).map(([videoCode, similarity, timestamp], i) => ({
      videoCode, similarity, timestamp, thumbUrl: '',
      thumbDataUrl: drawPhoto({ name: videoCode, width: 1920, height: 1080 }, 320, (attrs) => sceneSvg({ contentKey: `demo-${700 + i}`, scene: i }, attrs)),
    }))
    return { ok: true, results, error: null }
  },
  async renameMediaFile({ contentKey, path, newStem, renameCompanions = true }) {
    await wait(500)
    const { dir, stem, ext } = splitPath(path)
    if (stemProblem(newStem, ext)) throw new Error('新文件名为空、含非法字符或使用了 Windows 保留名称')
    if (missingPaths.has(path)) throw new Error('请选择有效的媒体文件')
    const item = library.find((i) => i.contentKey === contentKey && i.fullPath === path)
    if (!item) throw new Error('内容标识与原路径不匹配，请刷新索引')
    const newName = newStem + ext
    const newPath = dir + newName
    if (library.some((i) => i !== item && !missingPaths.has(i.fullPath) && pathKey(i.fullPath) === pathKey(newPath))) throw new Error(`目标已存在，不能覆盖：${newPath}`)
    // 演示数据没有真实的伴随文件：有番号的视频当作带字幕与 .nfo
    const renamedCompanions = renameCompanions && stem !== newStem && item.fileType === 'video' && item.code ? [`${dir}${newStem}.nfo`, `${dir}${newStem}.srt`] : []
    missingPaths.delete(newPath)
    // 字幕没有跟着改名，就不再与视频同名
    if (!renameCompanions) subtitled.delete(contentKey)
    library = library.map((i) => (i === item ? { ...i, fullPath: newPath, name: newName } : i))
    faces = faces.map((f) => (f.contentKey === contentKey && f.fullPath === path ? { ...f, fullPath: newPath, name: newName } : f))
    return {
      ok: true, oldPath: path, newPath, newName, renamedCompanions,
      summary: `已同步索引，重命名 ${renamedCompanions.length + 1} 个文件（含 ${renamedCompanions.length} 个伴随文件）`,
    }
  },
  async addTags(keys, tags) {
    await wait(120)
    return edit(keys, (item) => withManualTags(item, tags))
  },
  async removeTags(keys, tags) {
    await wait(120)
    return edit(keys, (item) => withoutManualTags(item, tags))
  },
  async openFile(fullPath) {
    await wait(60)
    // 与后端一致：只允许打开图片与视频
    if (planKind({ name: fullPath, isDir: false }) === 'other' || missingPaths.has(fullPath)) throw new Error('请选择有效的媒体文件')
  },
  async reveal(fullPath) {
    await wait(60)
    if (missingPaths.has(fullPath)) throw new Error('文件或目录不存在')
  },
  async runTask(task) {
    cancelFlag = false
    const say = (message: string, percent?: number) => listeners.forEach((cb) => cb({ message, percent }))
    say('正在加载本地媒体引擎')
    await wait(500)
    if (task.kind === 'face_scan' || task.kind === 'face_recluster') return runFaceTask(task, say)
    if (task.kind === 'face_enroll') return runEnroll(task, say)
    if (task.kind === 'face_auto_name') return runAutoName(task.allowWeb === true, say)
    if (task.kind === 'face_fetch_avatars') return runAvatars(task, say)
    if (task.kind === 'face_fetch_profiles') return runProfiles(task, say)
    if (task.kind === 'face_refresh_covers') return runRefreshCovers(say)
    if (task.kind === 'face_find_duplicates') return runDuplicates(task, say)
    if (task.kind === 'normalize_tags') return runNormalizeTags(task.roots, say)
    const { scope, paths = [], searchParams } = task
    const targets = library.filter((i) =>
      ((task.kind !== 'enrich_plot' && task.kind !== 'media_identify' && task.kind !== 'subtitle_generate' && task.kind !== 'backfill_release_years' && task.kind !== 'scan_video_attributes') || i.fileType === 'video') && (
        scope === 'matched' ? !!searchParams && matches(i, searchParams)
          : scope === 'roots' ? inRoots(i, task.roots)
            : paths.includes(i.fullPath)))
    if (task.kind === 'media_identify') return runIdentify(targets, task.allowWeb === true, task.useAvscan ?? true, say)
    if (task.kind === 'subtitle_generate') return runSubtitles(targets, task, say)
    if (task.kind === 'backfill_release_years') return runBackfillYears(targets, task.allowWeb === true, say)
    if (task.kind === 'scan_video_attributes') return runScanAttributes(targets, task, say)
    if (!targets.length) return { ok: false, summary: '任务范围内没有媒体文件' }
    const chunk = task.kind === 'auto_tag' ? 24 : 1
    const pause = task.kind === 'auto_tag' ? 160 : 700
    let done = 0
    let offline = 0
    let localMade = 0
    const made = () => (localMade ? `（其中本地音画生成 ${localMade} 个）` : '')
    for (let at = 0; at < targets.length; at += chunk) {
      if (cancelFlag) return { ok: false, summary: `已取消，已完成的 ${done} 项结果${made()}保留。` }
      const batch = targets.slice(at, at + chunk)
      say(task.kind === 'auto_tag'
        ? `向量打标 ${Math.min(at + chunk, targets.length)}/${targets.length}`
        : `${task.kind === 'vlm_tag' ? '视觉打标' : '提炼剧情'} ${at + 1}/${targets.length}：${batch[0].name}`)
      await wait(pause)
      for (const item of batch) {
        const s = SCENES[item.scene]
        if (task.kind === 'auto_tag') put(item, 'embed_auto', s.auto)
        else if (task.kind === 'vlm_tag') {
          // 人工锁定的资料不覆盖，标签照常补充
          if (!item.manualLocked) item.caption = s.caption
          put(item, 'vlm_caption', s.vlm)
        } else {
          const film = ALL_FILMS.find((f) => f.title === item.title)
          if ((item.plotSummary && !task.force) || item.manualLocked) continue
          // 与引擎一致：没有番号，或已确认网上查无资料的才走本地；未允许联网的番号留待下次联网
          if (task.localFallback && (!item.code || item.webStatus === 'not_found')) {
            say(`本地音画生成 ${at + 1}/${targets.length}：${item.name}`)
            await wait(pause)
            const { plot, tags } = localPlot(item)
            Object.assign(item, { plotSummary: plot, plotSource: 'local_av' })
            put(item, 'plot_tag', tags)
            localMade++
            done++
            continue
          }
          if (!film) continue
          if (!task.allowWeb) {
            offline++
            continue
          }
          Object.assign(item, { actor: film.actor, plotSummary: film.plot, plotSource: 'web', webStatus: 'found' })
          put(item, 'plot_tag', film.tags)
        }
        done++
      }
    }
    return { ok: true, summary: `演示任务完成：处理 ${targets.length} 项，更新 ${done} 项${made()}${offline ? `，未允许联网 ${offline} 项` : ''}。` }
  },
  async cancelTask() {
    cancelFlag = true
  },
  async onProgress(cb) {
    listeners.add(cb)
    return () => listeners.delete(cb)
  },
  async searchApiStatus() {
    await wait(60)
    return {
      serperConfigured: !!searchKeys.serper.length,
      tavilyConfigured: !!searchKeys.tavily.length,
      serperMasked: searchKeys.serper[0] ?? '',
      tavilyMasked: searchKeys.tavily[0] ?? '',
      serperCount: searchKeys.serper.length,
      tavilyCount: searchKeys.tavily.length,
      serperMasks: [...searchKeys.serper],
      tavilyMasks: [...searchKeys.tavily],
      configPath: `${config.engineDir}\\整理记录\\搜索API配置.json`,
    }
  },
  async saveSearchApiKeys({ serperKey, tavilyKey, clearSerper, clearTavily, append, removeSerperIndex, removeTavilyIndex }) {
    await wait(150)
    // 演示模式同样只留脱敏结果
    const mask = (key: string) => (key.length > 8 ? `${key.slice(0, 4)}********${key.slice(-4)}` : '********')
    const maskAll = (keys: string) => keys.split('\n').map(mask)
    const next = (current: string[], keys?: string | null, clear?: boolean, removeIndex?: number) => {
      if (clear) return []
      const kept = current.filter((_, i) => i !== removeIndex)
      return keys ? [...(append ? kept : []), ...maskAll(keys)] : kept
    }
    searchKeys = {
      serper: next(searchKeys.serper, serperKey, clearSerper, removeSerperIndex),
      tavily: next(searchKeys.tavily, tavilyKey, clearTavily, removeTavilyIndex),
    }
  },
  async tagVocab() {
    await wait(80)
    return vocab.map((v) => ({ ...v }))
  },
  async saveTagVocab(next) {
    await wait(150)
    vocab = next.map((v) => ({ tag: v.tag, prompt: v.prompt || v.tag, category: v.category || '自定义' }))
  },
  async clearAutoTags(roots) {
    await wait(200)
    let changed = 0
    library = library.map((item) => {
      if (!inRoots(item, roots)) return item
      const tagSources: MediaItem['tagSources'] = {}
      for (const tag of item.tags) {
        const rest = item.tagSources[tag].filter((s) => s !== 'embed_auto')
        changed += item.tagSources[tag].length - rest.length
        if (rest.length) tagSources[tag] = rest
      }
      return { ...item, tagSources, tags: item.tags.filter((t) => tagSources[t]) }
    })
    return { changed }
  },
  async facePersons(roots, query) {
    await wait(160)
    const groups = new Map<number, DemoFace[]>()
    for (const face of visibleFaces(roots)) groups.set(face.personId, [...(groups.get(face.personId) ?? []), face])
    // 与后端一致：没有人脸样本、但演员字段里有作品的已命名人物同样列出
    for (const [personId, name] of personNames) if (name && !groups.has(personId) && personWorks(personId, roots).length) groups.set(personId, [])
    return [...groups]
      .map(([personId, list]) => {
        const cover: DemoFace | undefined = list.find((f) => f.faceId === covers.get(personId)) ?? localCover(personId, list)
        const web = webAvatars.get(personId)
        const online = web && web.faceId === covers.get(personId)
        return {
          personId,
          name: personNames.get(personId) ?? '',
          fileCount: personWorks(personId, roots).length,
          faceCount: list.length,
          coverFaceId: online ? web.faceId : cover?.faceId ?? null,
          coverThumbPath: online ? `demo-face/web/${personId}` : cover?.thumbPath ?? '',
          rating: personRatings.get(personId) ?? 0,
          ...(profiles.get(personId) ?? NO_PROFILE),
        }
      })
      .filter((p) => p.name.toLowerCase().includes((query ?? '').trim().toLowerCase()))
      .sort((a, b) => b.fileCount - a.fileCount || b.faceCount - a.faceCount || a.personId - b.personId)
  },
  async faceThumbnail(thumbPath) {
    await wait(60 + Math.random() * 180)
    const web = thumbPath.startsWith('demo-face/web/') && webAvatars.get(Number(thumbPath.split('/')[2]))
    if (web) return drawPortrait(web.look, web.faceId)
    const [, look, faceId] = thumbPath.split('/').map(Number)
    return drawPortrait(look, faceId)
  },
  async personMedia({ personId, roots, limit, offset = 0 }) {
    await wait(140)
    const hits = personWorks(personId, roots).sort((a, b) => a.fullPath.localeCompare(b.fullPath, 'zh-CN'))
    return { total: hits.length, items: marked(hits.slice(offset, offset + (limit ?? hits.length))) }
  },
  async personFaces(personId, limit) {
    await wait(140)
    return visibleFaces().filter((f) => f.personId === personId).sort(clearest).slice(0, limit)
  },
  async setPersonCover(personId, faceId) {
    await wait(120)
    if (!faces.some((f) => f.faceId === faceId && f.personId === personId)) throw new Error('这张人脸不属于该人物')
    covers.set(personId, faceId)
    return { changed: 1 }
  },
  async setMediaRating(contentKey, rating) {
    await wait(120)
    let changed = 0
    library = library.map((i) => {
      if (i.contentKey !== contentKey || (i.rating ?? 0) === rating) return i
      changed++
      return { ...i, rating }
    })
    return { changed }
  },
  async setPersonRating(personId, rating) {
    await wait(120)
    if (!personNames.has(personId) || (personRatings.get(personId) ?? 0) === rating) return { changed: 0 }
    personRatings.set(personId, rating)
    return { changed: 1 }
  },
  async updatePersonProfile({ personId, profileLocked = true, ...change }) {
    await wait(160)
    const [min, max] = PROFILE_LIMITS.weightKg
    if (change.weightKg != null && !(change.weightKg >= min && change.weightKg <= max)) throw new Error('体重（weightKg）须在 35 至 120 千克之间')
    if (change.profileTags) change.profileTags = mergeProfileTags([], change.profileTags.join()).slice(0, PROFILE_TAG_MAX)
    // 与后端一致：不传的字段不动，null 与空串清空，缺省保存即锁定
    const now = profiles.get(personId) ?? NO_PROFILE
    const next = { ...now, ...change, profileLocked }
    if (!personNames.has(personId) || JSON.stringify(next) === JSON.stringify(now)) return { changed: 0 }
    profiles.set(personId, next)
    return { changed: 1 }
  },
  /** 与引擎一致：先看本地线索，配好 Key 才联网查番号；同一人可能有几个候选 */
  async lookupUnnamedPerson(personId) {
    cancelFlag = false
    const say = (message: string) => listeners.forEach((cb) => cb({ message }))
    say('正在加载本地媒体引擎')
    await wait(500)
    const items = personWorks(personId)
    const codes = hasSearchKey() ? [...new Set(items.map((i) => i.code).filter(Boolean))].slice(0, 5) : []
    const votes = new Map<string, NameCandidate>()
    const vote = (name: string, weight: number, source: string, sampleCode: string) => {
      const row = votes.get(name) ?? { name, votes: 0, source, sampleCode }
      votes.set(name, { ...row, votes: row.votes + weight })
    }
    for (const item of items) for (const name of splitActors(item.actor)) vote(name, 0.75, 'actor', item.code)
    let codesChecked = 0
    for (const code of codes) {
      if (cancelFlag) break
      say(`联网查演员 ${codesChecked + 1}/${codes.length}：${code}`)
      await wait(600)
      codesChecked++
      const names = splitActors(ALL_FILMS.find((f) => f.title === items.find((i) => i.code === code)?.title)?.actor ?? '')
      for (const name of names) vote(name, names.length === 1 ? 2 : 1, 'web', code)
    }
    const candidates = [...votes.values()].sort((a, b) => b.votes - a.votes).slice(0, 5)
    const names = candidates.map((c) => `${c.name}（${c.votes} 票）`).join('、')
    const done = `联网查询番号 ${codesChecked} 个，${names ? `候选人名：${names}。` : '没有找到候选人名。'}${codes.length ? '' : hasSearchKey() ? '没有可供查询的番号，未联网。' : '未配置 Serper / Tavily API Key，未联网。'}`
    return { ok: !cancelFlag, personId, candidates, codesChecked, summary: cancelFlag ? `已取消：${done}` : done, error: cancelFlag ? '已取消' : '' }
  },
  async exportPersonFace(personId, openUrl) {
    await wait(300)
    if (!visibleFaces().some((f) => f.personId === personId)) throw new Error('该人物没有可导出的封面')
    // 演示模式不写文件，也不打开资源管理器与网页
    return { ok: true, exportedPath: `C:\\Users\\示例\\AppData\\Local\\Temp\\czkawka_face_lookup\\person_${personId}.jpg`, openedUrl: openUrl, summary: '已导出头像，请手动拖入识图页面' }
  },
  async clearFaces(mode) {
    await wait(300)
    const removed = visibleFaces().filter((f) => mode === 'all' || f.gender === 1)
    faces = mode === 'all' ? [] : faces.filter((f) => f.gender !== 1)
    if (mode === 'all') {
      scanned = false
      recognized.clear()
      personNames.clear()
      aliases.clear()
      covers.clear()
      reratedCovers.clear()
      webAvatars.clear()
      personRatings.clear()
      profiles.clear()
    }
    return { changed: removed.length }
  },
  async applyIdentity({ contentKey, code, actor, title, plotSummary, caption, forceOverwriteLocked }) {
    await wait(200)
    // 与后端一致：非空字段覆盖原值，空缺的不动
    const fields = Object.fromEntries(Object.entries({ code, actor, title, plotSummary, caption }).filter(([, value]) => value?.trim()))
    if (!Object.keys(fields).length) return { changed: 0 }
    const old = library.find((i) => i.contentKey === contentKey)
    const conflict = [[actor, old?.actor], [plotSummary, old?.plotSummary], [caption, old?.caption]]
      .some(([next, now]) => next?.trim() && now?.trim() && next.trim() !== now)
    if (old?.manualLocked && conflict && !forceOverwriteLocked) {
      throw new Error('已人工锁定，本次未写入。覆盖已有演员、剧情或画面描述前，请先解锁或确认强制覆盖。')
    }
    library = library.map((i) => (i.contentKey === contentKey ? { ...i, ...fields, ...(fields.plotSummary && { plotSource: 'web' }) } : i))
    return { changed: 1 }
  },
  async updateMetadata({ contentKey, manualLocked, actor, releaseYear, plotSummary, caption, subtitleStatus, mosaicStatus }) {
    await wait(200)
    if (releaseYear && (releaseYear < YEAR_RANGE[0] || releaseYear > YEAR_RANGE[1])) throw new Error('发行/拍摄年份必须在 1970 到 2030 之间')
    // 与后端一致：undefined 保留原值，空串或 null 清空，改动默认锁定
    const fields = Object.fromEntries(Object.entries({ actor, releaseYear, plotSummary, caption, subtitleStatus, mosaicStatus }).filter(([, value]) => value !== undefined))
    const locked = manualLocked ?? Object.keys(fields).length > 0
    if (manualLocked === undefined && !locked) return { changed: 0 }
    let changed = 0
    library = library.map((i) => {
      if (i.contentKey !== contentKey) return i
      const rewritten = plotSummary !== undefined && plotSummary !== i.plotSummary
      const next = { ...i, ...fields, manualLocked: locked, ...(rewritten && { plotSource: plotSummary.trim() ? 'manual' : null }) }
      changed = Number(!!i.manualLocked !== locked || JSON.stringify(next) !== JSON.stringify({ ...i, manualLocked: locked }))
      return next
    })
    return { changed }
  },
  async removeMissingMediaItem(contentKey, path) {
    await wait(200)
    if (!missingPaths.has(path)) throw new Error('文件仍然存在，不可作为失效项移除')
    return dropMissing((i) => i.contentKey === contentKey && i.fullPath === path)
  },
  async purgeMissingMediaItems(roots) {
    await wait(700)
    if (roots.some((root) => !root.trim())) throw new Error('目录范围无效')
    return dropMissing((i) => missingPaths.has(i.fullPath) && inRoots(i, roots))
  },
  async batchAssignActor({ contentKeys = [], folderPath, actor, mode = 'append', lockManual = true }) {
    await wait(400)
    const name = actor.trim()
    const folder = folderPath?.trim()
    if (!name) throw new Error('演员姓名不能为空')
    if (!contentKeys.length && !folder) throw new Error('请选择媒体或指定文件夹')
    const keys = new Set(contentKeys)
    let changed = 0
    library = library.map((i) => {
      if (!keys.has(i.contentKey) && !(folder && inRoots(i, [folder]))) return i
      const old = splitActors(i.actor)
      const next = mode === 'replace' ? name : old.some((a) => foldName(a) === foldName(name)) ? i.actor : [...old, name].join('、')
      const locked = lockManual || !!i.manualLocked
      if (next === i.actor && locked === !!i.manualLocked) return i
      changed++
      return { ...i, actor: next, manualLocked: locked }
    })
    return { changed }
  },
  async renamePerson(personId, name, sync) {
    await wait(160)
    const old = personNames.get(personId) ?? ''
    personNames.set(personId, name)
    if (sync && name) syncActor(personId, name, old)
    return { changed: Number(old !== name) }
  },
  async mergePersons(target, sources) {
    await wait(200)
    // 与后端一致：任何一方已被合并时整体拒绝
    if ([target, ...sources].some((id) => !personNames.has(id))) throw new Error('人物不存在或已被合并')
    const changed = moveFaces((f) => sources.includes(f.personId), target)
    for (const id of sources) {
      const names = [personNames.get(id)!, ...[...aliases].filter(([, owner]) => owner === id).map(([alias]) => alias)]
      dropPerson(id)
      names.filter((name) => name && name !== personNames.get(target)).forEach((name) => aliases.set(name, target))
    }
    return { changed }
  },
  async splitFaces(faceIds, newName) {
    await wait(200)
    const personId = nextPerson++
    personNames.set(personId, newName ?? '')
    return { personId, movedFaces: moveFaces((f) => faceIds.includes(f.faceId), personId) }
  },
  async deleteFacePerson(personId, ignoreDir) {
    await wait(200)
    const own = faces.filter((f) => f.personId === personId)
    if (!own.length && !personNames.has(personId)) throw new Error('人物不存在或已被合并')
    const name = personNames.get(personId) ?? ''
    let changed = own.length + 1
    if (name) {
      if (ignoreDir) ignoredDirs.add(name)
      const keys = new Set(own.map((f) => f.contentKey))
      // 与后端一致：只去掉完全同名的演员，合演的其他人与已锁定的文件不动
      library = library.map((i) => {
        const actors = i.actor.split('、')
        if (!keys.has(i.contentKey) || i.manualLocked || !actors.includes(name)) return i
        changed++
        return { ...i, actor: actors.filter((actor) => actor !== name).join('、') }
      })
    }
    faces = faces.filter((f) => f.personId !== personId)
    dropPerson(personId)
    return { changed }
  },
  async deleteFaceSamples(faceIds) {
    await wait(200)
    if (!faceIds.length) throw new Error('请先选择人脸')
    const gone = faces.filter((f) => faceIds.includes(f.faceId))
    faces = faces.filter((f) => !faceIds.includes(f.faceId))
    for (const personId of new Set(gone.map((f) => f.personId))) {
      if (!personNames.get(personId) && !faces.some((f) => f.personId === personId)) dropPerson(personId)
      // 封面被删掉后重新挑选
      else if (gone.some((f) => f.faceId === covers.get(personId))) covers.delete(personId)
    }
    return { changed: gone.length }
  },
  async pickImage() {
    await wait(200)
    return REFERENCE
  },
  async extractFaceCandidates({ path, maxFrames = 12, timestamps, autoExpand = false, burstRadius = 0 }) {
    cancelFlag = false
    const say = (message: string) => listeners.forEach((cb) => cb({ message }))
    const failed = (error: string) => ({
      ok: false, path, duration: 0, candidates: [], error, summary: error === '已取消' ? '已取消。' : `提取人脸失败：${error}`,
    })
    say('正在加载本地媒体引擎')
    await wait(500)
    if (!/^([a-z]:[\\/]|\\\\)/i.test(path)) return failed('需要绝对路径')
    const kind = planKind({ name: path, isDir: false })
    if (kind === 'other') return failed('不支持的文件类型')
    const item = library.find((i) => i.fullPath === path)
    const duration = kind === 'video' ? item?.duration ?? 1500 : 0
    const frames = Math.min(maxFrames, 24)
    const wanted = timestamps?.length ? [...new Set(timestamps.map((t) => Math.min(t, Math.max(0, duration - 0.1))))] : undefined
    const times = kind !== 'video' ? [0] : wanted?.slice(0, 12) ?? Array.from({ length: frames }, (_, i) => (duration * (i + 0.5)) / frames)
    const film = ALL_FILMS.find((f) => f.title === item?.title)
    const known = [...film?.actor.split('、').map((name) => actorLook.get(name)!) ?? [], ...faces.filter((f) => f.contentKey === item?.contentKey).map((f) => f.look)]
    const looks = known.length ? known : [path.length % (LOOKS - 1)]
    const found: ManualFaceCandidate[] = []
    let framesChecked = 0
    let total = times.length
    /** 看一个画面，返回其中的人脸；已取消时为 undefined */
    const look = async (sec: number) => {
      say(`识别画面 ${++framesChecked}/${total}：${path.split(/[\\/]/).pop()}`)
      await wait(140)
      return cancelFlag ? undefined : pickFaces(path, looks, Math.round(sec * 1000) / 1000)
    }
    const clear = (list: ManualFaceCandidate[]) => list.some((c) => c.quality >= CLEAR_QUALITY && c.gender !== 1)
    const bursting = !!wanted && burstRadius > 0
    if (bursting) {
      // 每个时间点前后均匀连拍 5 帧，只留人脸最清晰的一帧
      total = times.length * 5
      for (const sec of times) {
        let best: ManualFaceCandidate[] = []
        for (let i = -2; i <= 2; i++) {
          const list = await look(Math.min(Math.max(0, sec + (burstRadius * i) / 2), Math.max(0, duration - 0.1)))
          if (!list) return failed('已取消')
          if (Math.max(0, ...list.map((c) => c.quality)) > Math.max(0, ...best.map((c) => c.quality))) best = list
        }
        found.push(...best)
      }
    } else {
      for (const sec of times) {
        const list = await look(sec)
        if (!list) return failed('已取消')
        found.push(...list)
      }
    }
    let roundsUsed = 1
    // 没有清晰正脸时在空档处补抽到 24、48 帧，一抓到就停
    const seen = [...times]
    for (const target of autoExpand && !wanted && kind === 'video' ? [24, 48] : []) {
      if (clear(found)) break
      const gaps = Array.from({ length: target }, (_, i) => (duration * (i + 0.5)) / target).filter((t) => seen.every((s) => Math.abs(s - t) >= 1)).slice(0, target - seen.length)
      if (!gaps.length) continue
      roundsUsed++
      total += gaps.length
      say(`没有抓到清晰正脸，第 ${roundsUsed} 轮加密取样到 ${total} 帧`)
      await wait(300)
      for (const sec of gaps) {
        const list = await look(sec)
        if (!list) return failed('已取消')
        seen.push(sec)
        found.push(...list)
        if (clear(list)) break
      }
    }
    const candidates = found.sort((a, b) => b.quality - a.quality).slice(0, 36)
    return {
      ok: true, path, duration, candidates, roundsUsed, framesChecked, error: '',
      summary: `查看 ${framesChecked} 个画面${roundsUsed > 1 ? `（自动加密取样，共 ${roundsUsed} 轮）` : ''}${bursting ? `（${times.length} 个时间点各连拍 5 帧，每处只留最清晰的一帧）` : ''}，${found.length ? `找到人脸 ${found.length} 张` : '没有检测到人脸，可换几个时间点再试'}。`,
    }
  },
  async commitManualFaces({ personId, path, candidates, setCover = false }) {
    await wait(500)
    const failed = (error: string) => ({ ok: false, added: 0, personId, coverFaceId: null, faceIds: [], error, summary: `写入人脸失败：${error}` })
    if (!candidates.length) return failed('请至少选择一张人脸')
    const name = personNames.get(personId)
    if (name === undefined) return failed(`人物不存在或已被合并：${personId}`)
    if (candidates.some((c) => !extracted.has(c.id))) return failed('候选人脸格式无效')
    let item = library.find((i) => i.fullPath === path)
    if (!item) {
      // 粘贴的路径不在索引里：写入时一并登记
      const fileType = planKind({ name: path, isDir: false })
      const added = {
        scene: 0, contentKey: `demo-${20000 + library.length}`, fullPath: path, name: path.split(/[\\/]/).pop()!, fileType, code: '', actor: '', title: '',
        caption: '', plotSummary: '', tags: [], tagSources: {}, webStatus: '', duration: fileType === 'video' ? 1500 : null,
      }
      library = [...library, added]
      item = added
    }
    const { contentKey, fullPath, name: fileName } = item
    recognized.add(contentKey)
    const faceIds: number[] = []
    let added = 0
    for (const { id, frameSec, detScore, quality, gender } of candidates) {
      const { look, shot } = extracted.get(id)!
      const thumbPath = `demo-face/${look}/${shot}`
      const same = faces.find((f) => f.contentKey === contentKey && f.thumbPath === thumbPath)
      added += Number(same?.personId !== personId)
      const faceId = same?.faceId ?? Math.max(0, ...faces.map((f) => f.faceId)) + 1
      if (same) faces = faces.map((f) => (f === same ? { ...f, personId } : f))
      else faces = [...faces, { faceId, look, personId, contentKey, fullPath, name: fileName, frameSec, detScore, quality, gender, thumbPath }]
      faceIds.push(faceId)
    }
    if (setCover) covers.set(personId, faceIds[0])
    // 人工锁定的不改，已有的其他演员保留
    const synced = !!name && !item.manualLocked && !splitActors(item.actor).includes(name)
    if (synced) library = library.map((i) => (i.contentKey === contentKey ? { ...i, actor: [i.actor, name].filter(Boolean).join('、') } : i))
    const own = faces.filter((f) => f.personId === personId)
    const kept = faceIds.length - added
    return {
      ok: true, added, personId, faceIds, error: '', coverFaceId: covers.get(personId) ?? localCover(personId, own).faceId,
      summary: `已为${name ? `「${name}」` : '该人物'}加入人脸 ${fmt(added)} 张${kept ? `（另有 ${fmt(kept)} 张原本就属于该人物）` : ''}${setCover ? '，并设为封面' : ''}${synced ? '，已同步演员字段' : ''}。`,
    }
  },
  /** 与引擎一致：同样的关键词得到同一批，不列男性，所以男性人物没有备选 */
  async searchPersonAvatars({ personId, limit = 8, queryExtra = '' }) {
    cancelFlag = false
    const say = (message: string) => listeners.forEach((cb) => cb({ message }))
    const name = personNames.get(personId) ?? ''
    const failed = (error: string) => ({
      ok: false, personId, name, candidates: [], error, summary: error === '已取消' ? '已取消。' : `搜索备选头像失败：${error}`,
    })
    say('正在加载本地媒体引擎')
    await wait(400)
    if (!personNames.has(personId)) return failed(`人物不存在或已被合并：${personId}`)
    if (!name) return failed('该人物还没有名字，请先命名')
    if (/[\\/:＼／]/.test(queryExtra)) return failed('补充关键词形似路径，未联网搜索')
    if (!hasSearchKey()) return failed(avatarKeyError)
    const pages = 12
    say(`联网搜索备选头像：${name}`)
    for (let i = 1; i <= pages; i++) {
      await wait(140)
      if (cancelFlag) return failed('已取消')
      say(`${name}：核对图片 ${i}/${pages}`)
    }
    const own = faces.filter((f) => f.personId === personId)
    const look = actorLook.get(name) ?? own[0]?.look ?? personId % (LOOKS - 1)
    const seed = [...`${name} ${queryExtra.trim()}`].reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) | 0, 7)
    const rand = rng(seed)
    const found: WebAvatarCandidate[] = MALE.has(look) ? [] : Array.from({ length: 6 }, (_, i) => {
      // 最后一张混入长得像的别人，相似度明显偏低
      const stranger = i === 5
      const face = { faceId: 1_000_000 + ((seed >>> 0) % 8_000_000) + i, look: stranger ? (look === 0 ? 3 : 0) : look }
      const dataUrl = drawPortrait(face.look, face.faceId)
      offered.set(dataUrl, face)
      return {
        id: `${(seed >>> 0).toString(16)}-${i}`, dataUrl, vecB64: 'ZGVtbw==', quality: 0.6 + rand() * 0.35,
        similarity: own.length ? (stranger ? 0.21 : 0.78 - i * 0.06 + rand() * 0.04) : null,
        detScore: 0.8 + rand() * 0.19, title: `${name}${queryExtra.trim() || '个人照'}（演示 ${i + 1}）`, sourceUrl: `https://example.com/avatar/${i + 1}`,
      }
    })
    const candidates = found.slice(0, limit)
    return {
      ok: true, personId, name, candidates, error: '',
      summary: `为「${name}」搜到图片 ${pages} 张，${candidates.length ? `列出备选头像 ${candidates.length} 张。` : '没有合适的头像，可换关键词再试。'}`,
    }
  },
  async applyPersonAvatar({ personId, dataUrl }) {
    await wait(500)
    const failed = (error: string) => ({ ok: false, personId, coverFaceId: null, error, summary: `设置头像失败：${error}` })
    const face = offered.get(dataUrl)
    if (!personNames.has(personId)) return failed(`人物不存在或已被合并：${personId}`)
    if (!face) return failed('头像不是有效的 JPEG 或 PNG 图片')
    webAvatars.set(personId, face)
    covers.set(personId, face.faceId)
    return { ok: true, personId, coverFaceId: face.faceId, error: '', summary: `已把选中的图片设为「${personNames.get(personId)}」的头像并锁定。` }
  },
  async searchByFace({ roots, minSim = 0.42, limit }) {
    cancelFlag = false
    listeners.forEach((cb) => cb({ message: '正在提取参考人脸并匹配索引' }))
    for (let i = 0; i < 12; i++) {
      await wait(100)
      if (cancelFlag) return { ok: false, matches: [], error: '已取消' }
    }
    const best = new Map<string, DemoFace & { similarity: number }>()
    for (const face of visibleFaces(roots)) {
      const roll = rng(face.faceId * 53 + 11)()
      // 本人在 0.5 以上，长得像的另一位落在门槛附近
      const similarity = face.look === 0 ? 0.52 + roll * 0.42 : face.look === 3 ? 0.3 + roll * 0.18 : 0
      if (similarity >= minSim && similarity > (best.get(face.contentKey)?.similarity ?? 0)) best.set(face.contentKey, { ...face, similarity })
    }
    return {
      ok: true,
      matches: [...best.values()].sort((a, b) => b.similarity - a.similarity).slice(0, limit).map((f) => ({
        item: marked(library.filter((i) => i.contentKey === f.contentKey))[0],
        similarity: f.similarity,
        frameSec: f.frameSec,
        thumbPath: f.thumbPath,
      })),
    }
  },
}
