// 「安全查重」的演示数据：文件、磁盘与批次全部虚构，不读取也不移动任何真实文件。
import type { DedupFile, DedupFileType, DedupGroup, QuarantineBatch } from '../types'
import { copiesOf, kindOf, withKeep } from './dedup'
import type { Api } from './ipc'

type DedupApi = Pick<Api, 'dedupScan' | 'dedupAnalyze' | 'dedupCompare' | 'dedupQuarantine' | 'quarantineBatches' | 'restoreBatch'>

interface Tools {
  wait(ms: number): Promise<void>
  say(message: string): void
  /** 新任务开始，清除上一次的取消标记 */
  begin(): void
  cancelled(): boolean
  /** 画一张风景图，返回 data URL；同一个 seed 画面相同 */
  scene(seed: number, kind: number): string
}

const BUS: Record<string, string> = { 'D:': 'NVMe', 'E:': 'SATA', 'F:': 'USB', 'G:': '可移动或未知' }
const DAY = 86400
const START = 1735689600

interface Seed {
  mb: number
  /** 画面种类，对应 mock.ts 的 SCENES；文档类没有画面 */
  scene?: number
  paths: string[]
  /** 两张图之间的差异，演示像素对比 */
  diff?: 'local_diff' | 'burst'
  nearProgram?: boolean
  /** AI 分析后的结论；缺省沿用规则 */
  ai?: { status: 'AI推荐' | '待复核'; keep?: number; category: string; reason: string }
}

const SEEDS: Seed[] = [
  { mb: 8.4, scene: 5, paths: ['D:\\示例媒体\\旅行\\2025 海岛\\DSC_0412.jpg', 'D:\\示例媒体\\下载\\DSC_0412.jpg', 'D:\\示例媒体\\下载\\DSC_0412 (1).jpg'] },
  { mb: 6.1, scene: 0, paths: ['E:\\相册备份\\旅行\\日落海滩.jpg', 'D:\\示例媒体\\旅行\\2025 海岛\\日落海滩.jpg'],
    ai: { status: 'AI推荐', keep: 1, category: '旅行 / 2025 海岛', reason: 'D 盘目录是同一次旅行的完整专题，E 盘只是零散备份' } },
  { mb: 24.8, scene: 3, paths: ['D:\\示例媒体\\摄影\\雪山徒步\\IMG_7731.CR3', 'F:\\移动备份\\相机卡导出\\IMG_7731.CR3'] },
  { mb: 1843, scene: 0, paths: ['E:\\示例影片\\短片\\灯塔来信_成片.mp4', 'E:\\示例影片\\新建文件夹\\灯塔来信_成片.mp4'] },
  { mb: 5.2, scene: 1, diff: 'local_diff', paths: ['D:\\示例媒体\\城市\\江边夜景_01.jpg', 'D:\\示例媒体\\城市\\精选\\江边夜景_01.jpg'],
    ai: { status: 'AI推荐', keep: 1, category: '城市 / 精选', reason: '「精选」是整理过的专题目录，原图在同级的混合目录里' } },
  { mb: 7.7, scene: 2, diff: 'burst', paths: ['D:\\示例媒体\\旅行\\山间清晨\\P1080221.jpg', 'E:\\相册备份\\山间清晨\\P1080221.jpg', 'F:\\移动备份\\山间清晨\\P1080221.jpg'],
    ai: { status: '待复核', category: '旅行 / 山间清晨', reason: '三处都是完整专题，正反序判断不一致，已转待复核' } },
  { mb: 312, scene: 4, paths: ['D:\\示例资料\\课程\\构图基础.mp4', 'E:\\课程归档\\构图基础.mp4'],
    ai: { status: '待复核', category: '课程归档', reason: '两处都是正式分类目录，无法判断哪边在用' } },
  { mb: 48, nearProgram: true, paths: ['D:\\示例工具\\便携看图\\samples\\示例图集.zip', 'D:\\示例媒体\\下载\\示例图集.zip'] },
  { mb: 2.3, paths: ['D:\\示例资料\\合同\\2025\\场地租赁协议.pdf', 'D:\\示例资料\\待整理\\场地租赁协议.pdf', 'E:\\资料备份\\场地租赁协议.pdf'],
    ai: { status: 'AI推荐', keep: 0, category: '合同 / 2025', reason: '按年份归档的合同目录最规范' } },
  { mb: 9.6, scene: 4, paths: ['D:\\示例媒体\\摄影\\林间小路\\forest_18.jpg', 'D:\\示例媒体\\摄影\\林间小路\\forest_18.jpeg', 'D:\\示例媒体\\桌面\\forest_18.jpg'] },
  { mb: 640, scene: 2, paths: ['E:\\示例影片\\剧集\\风过山谷_花絮.mkv', 'G:\\拷贝\\风过山谷_花絮.mkv'] },
  { mb: 4.4, scene: 5, paths: ['D:\\示例媒体\\壁纸\\海岛假期.png', 'E:\\相册备份\\壁纸\\海岛假期.png'],
    ai: { status: 'AI推荐', keep: 0, category: '壁纸', reason: '内置 NVMe 盘上的壁纸目录更完整' } },
  { mb: 126, paths: ['D:\\示例资料\\素材包\\音效合集.7z', 'D:\\示例资料\\下载\\音效合集.7z'] },
  { mb: 3.9, scene: 6, paths: ['D:\\示例媒体\\旅行\\古镇\\桥头合影.jpg', 'D:\\示例媒体\\旅行\\未分类\\桥头合影.jpg'] },
  { mb: 15.2, scene: 3, paths: ['E:\\相册备份\\雪景\\ridge.tif', 'D:\\示例媒体\\摄影\\雪山徒步\\ridge.tif'],
    ai: { status: '待复核', category: '摄影 / 雪山徒步', reason: 'AI 建议的磁盘与优先级冲突，转待复核' } },
  { mb: 88, scene: 6, paths: ['E:\\示例影片\\短片\\街区黄昏_延时.mov', 'E:\\示例影片\\短片\\副本\\街区黄昏_延时.mov'] },
]

const WEAK = /^(下载|桌面|待整理|未分类|副本|新建文件夹|拷贝)$/

function build(): DedupGroup[] {
  return SEEDS.map(({ mb, paths, nearProgram }, i) => {
    const size = Math.round(mb * 1024 * 1024) + i * 137
    const files = paths.map((path, j): DedupFile => {
      const folders = path.split('\\').slice(1, -1)
      return {
        path, size,
        name: path.slice(path.lastIndexOf('\\') + 1),
        drive: path.slice(0, 2),
        bus: BUS[path.slice(0, 2)],
        folderClass: folders.some((f) => WEAK.test(f)) ? '临时/下载' : folders.length ? '具体分类' : '普通',
        depth: folders.filter((f) => !WEAK.test(f)).length,
        mtime: START + (i * 17 + j * 5) * DAY,
        isKeep: j === 0,
      }
    })
    return {
      id: i + 1, size, files, nearProgram: !!nearProgram,
      crossDrive: new Set(files.map((f) => f.drive)).size > 1,
      aiStatus: '规则', aiCategory: '', aiReason: '', selected: false, keepIndex: 0,
    }
  })
}

const inType = (type: DedupFileType | undefined, name: string) => {
  const kind = kindOf(name)
  return !type || type === '全部文件'
    || (type === '仅文档/压缩包' ? kind === 'other' : kind === 'image' ? type !== '仅视频' : kind === 'video' && type !== '仅图片/RAW')
}

/** 差异区域，与 drawBird 画的位置一致。 */
const DIFF = { x: 0.6, y: 0.2, w: 0.12, h: 0.1 }
const drawBird = (src: string) => {
  const birds = '<g fill="none" stroke="#1b2030" stroke-width="3" stroke-linecap="round"><path d="M298 82 q9 -11 17 0 q9 -11 17 0"/><path d="M318 72 q6 -7 11 0 q6 -7 11 0"/></g>'
  return src.replace(encodeURIComponent('</svg>'), encodeURIComponent(`${birds}</svg>`))
}

const RECORDS = 'D:\\示例\\Czkawka整理助手\\整理记录'

export function createDedupMock({ wait, say, begin, cancelled, scene }: Tools) {
  const draw = (seed: number) => scene(seed, SEEDS[seed]?.scene ?? 0)
  /** 尚未隔离的组 */
  let pending = build()
  /** 批次 → 可以恢复的组 */
  const moved = new Map<string, DedupGroup[]>()
  let batches: QuarantineBatch[] = [
    { batchId: '20251218_213045_118204', dirPath: `${RECORDS}\\20251218_213045_118204`, createdAt: '2025-12-18T21:30:45', movedCount: 42, restoredCount: 0, totalBytes: 3_870_000_000 },
    { batchId: '20251202_094412_530871', dirPath: `${RECORDS}\\20251202_094412_530871`, createdAt: '2025-12-02T09:44:12', movedCount: 9, restoredCount: 9, totalBytes: 126_400_000 },
  ]

  const seedOf = (path: string) => SEEDS.findIndex((s) => s.paths.includes(path))

  const api: DedupApi = {
    async dedupScan({ fileType }) {
      begin()
      const steps = [
        '1/4  检查目录 已访问 214 个目录 · 受保护 3 个', '2/4  比对文件内容 3,216 个文件',
        ...Array.from({ length: 10 }, (_, i) => `3/4  复核结果 已复核 ${((i + 1) * 120).toLocaleString('en-US')} / 1,200 组`), '4/4  保存查重结果',
      ]
      for (const step of steps) {
        say(step)
        await wait(180)
        if (cancelled()) return { ok: false, outDir: '', summary: '已取消', groups: [], error: '已取消' }
      }
      const groups = pending.filter((g) => inType(fileType, g.files[0].name))
      return { ok: true, outDir: `${RECORDS}\\演示扫描`, summary: `扫描完成：发现 ${groups.length} 组重复文件。`, groups: structuredClone(groups) }
    },

    async dedupAnalyze({ groups, includeVisual }) {
      begin()
      if (includeVisual) {
        say('正在体检目录画面')
        await wait(900)
      }
      const next = structuredClone(groups)
      const count = { ai: 0, review: 0, rule: 0, manual: 0 }
      for (const [i, group] of next.entries()) {
        if (cancelled()) return { ok: false, groups: [], summary: '已取消', error: '已取消' }
        say(`本地 AI 分析 正在分析第 ${i + 1} / ${next.length} 组（组 #${group.id}）`)
        await wait(150)
        const ai = SEEDS[group.id - 1]?.ai
        if (group.aiStatus === '人工') count.manual++
        else if (!ai) {
          Object.assign(group, { aiStatus: '规则', aiCategory: '', aiReason: '简单组，沿用目录规则' })
          count.rule++
        } else {
          next[i] = { ...withKeep(group, ai.keep ?? group.keepIndex, group.selected), aiStatus: ai.status, aiCategory: ai.category, aiReason: ai.reason }
          count[ai.status === 'AI推荐' ? 'ai' : 'review']++
        }
      }
      return { ok: true, groups: next, summary: `本地 AI 分析完成：AI 推荐 ${count.ai} 组，待复核 ${count.review} 组，规则直判 ${count.rule} 组，人工保留 ${count.manual} 组。` }
    },

    async dedupCompare({ pathA, pathB }) {
      await wait(500)
      const seed = seedOf(pathA)
      const base = draw(seed)
      const diff = SEEDS[seed]?.diff
      if (!diff) {
        return { ok: true, verdict: 'same_source', reason: '512px 局部像素复核通过，两张图没有可见差异', globalDiff: 0, maxBlockDiff: 0, edgeDiff: 0, previewA: base, previewB: base, box: null }
      }
      const other = drawBird(base)
      // 有飞鸟的始终是同一个文件，左右互换后画面跟着换
      const swapped = SEEDS[seed].paths.indexOf(pathA) > SEEDS[seed].paths.indexOf(pathB)
      return {
        ok: true, verdict: diff, globalDiff: 1.4, maxBlockDiff: 38.6, edgeDiff: 27.3, box: DIFF,
        reason: diff === 'burst' ? '同一机身 1.2 秒内连拍，右上方飞鸟位置不同' : '局部差异超限，右上方天空有一处明显不同，请看图确认',
        previewA: swapped ? other : base, previewB: swapped ? base : other,
      }
    },

    async dedupQuarantine({ groups, allowUsb }) {
      begin()
      const done = groups.filter((g) => allowUsb || !g.files.some((f) => /USB|可移动/.test(f.bus)))
      for (const [i, group] of done.entries()) {
        say(`正在校验并隔离 ${i + 1}/${done.length}：${group.files[group.keepIndex].name}`)
        await wait(260)
      }
      const files = done.flatMap(copiesOf)
      const skipped = groups.flatMap(copiesOf).length - files.length
      const ids = new Set(done.map((g) => g.id))
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const batchId = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}_${String(now.getMilliseconds()).padStart(6, '0')}`
      const dirPath = `${RECORDS}\\${batchId}`
      if (files.length) {
        moved.set(dirPath, pending.filter((g) => ids.has(g.id)))
        pending = pending.filter((g) => !ids.has(g.id))
        batches = [{ batchId, dirPath, createdAt: now.toISOString(), movedCount: files.length, restoredCount: 0, totalBytes: files.reduce((n, f) => n + f.size, 0) }, ...batches]
      }
      return { ok: true, moved: files.length, skipped, failed: 0, outDir: dirPath, summary: `成功隔离 ${files.length} 份，跳过 ${skipped} 份。` }
    },

    async quarantineBatches() {
      await wait(120)
      return batches.map((b) => ({ ...b }))
    },

    async restoreBatch({ dirPath }) {
      await wait(1400)
      const batch = batches.find((b) => b.dirPath === dirPath)
      if (!batch) throw new Error('找不到这个批次')
      const left = batch.movedCount - batch.restoredCount
      // 较早的演示批次有 2 份原位置已被占用，用来展示跳过
      const skipped = moved.has(dirPath) ? 0 : Math.min(2, left)
      const restored = left - skipped
      batch.restoredCount += restored
      pending = [...pending, ...(moved.get(dirPath) ?? [])].sort((a, b) => a.id - b.id)
      moved.delete(dirPath)
      return { ok: true, restored, skipped, failed: 0, summary: skipped ? `${skipped} 份原位置已有其他文件，仍留在隔离区。` : '全部文件已移回原位，快捷方式已收回。' }
    },
  }

  return {
    api,
    /** 查重演示文件的缩略图；不是演示文件时返回 null */
    thumbnail: (path: string) => (seedOf(path) < 0 ? null : draw(seedOf(path))),
  }
}
