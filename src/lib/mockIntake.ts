// 「智能入库」的演示数据：文件、人物与目录全部虚构，不读取也不移动任何真实文件。
import type { IntakeCategoryItem, IntakeChatMessage, IntakeConfidence, IntakePlanItem, IntakeState } from '../types'
import { pathKey } from './intake'
import type { Api } from './ipc'

type IntakeApi = Pick<Api, 'intakeState' | 'runIntakePlan' | 'runIntakeChat' | 'applyIntakePending' | 'updateIntakePlans' | 'executeIntakePlans' | 'resetIntakeSession'>

interface Tools {
  wait(ms: number): Promise<void>
  say(message: string): void
  /** 新任务开始，清除上一次的取消标记 */
  begin(): void
  cancelled(): boolean
  /** 移入完成，交给媒体库收录 */
  moved(plan: IntakePlanItem): void
}

/** 演示画面，对应 mock.ts 的 SCENES；没有明显线索的按编号轮换 */
const SCENE_WORDS: Array<[RegExp, number]> = [[/海岛|日落/, 5], [/夜/, 1], [/雪/, 3], [/山谷/, 2], [/林/, 4], [/剪影|旧城/, 6]]
export const intakeScene = ({ id, name }: Pick<IntakePlanItem, 'id' | 'name'>) => SCENE_WORDS.find(([word]) => word.test(name))?.[1] ?? id % 7

const SOURCE = 'E:\\示例下载\\待入库'
const TARGET = 'D:\\示例分类库'
const LOG = 'D:\\示例\\Czkawka整理助手\\整理记录\\入库_演示\\入库分拣流水.csv'

const CATEGORIES: Array<[rel: string, count: number]> = [
  ['人物', 0], ['人物/林知夏', 46], ['人物/周以宁', 31], ['人物/陈叙', 18], ['人物/顾南星', 7],
  ['短片', 24], ['短片/中字', 12], ['旅行', 0], ['旅行/海岛', 88], ['旅行/城市夜景', 53], ['文档', 9], ['文档/说明书', 34],
]

interface Seed {
  rel: string
  mb: number
  to?: string
  level: IntakeConfidence
  why: string
  code?: string
  face?: string
  /** 整个文件夹时的文件数 */
  files?: number
  /** 军师推演后的去向；web 表示要联网才查得到 */
  next?: string
  web?: boolean
  sub?: string
}

const SEEDS: Seed[] = [
  { rel: 'DEMO-201 灯塔来信.mp4', mb: 4310, to: '人物/林知夏', level: 'high', code: 'DEMO-201', face: '林知夏', why: '人脸库认出林知夏（相似度 0.83），且库中已有 46 部同一人物的影片', sub: '外挂中文字幕' },
  { rel: 'DEMO-214 潮汐之间.mp4', mb: 3880, to: '人物/林知夏', level: 'high', code: 'DEMO-214', face: '林知夏', why: '人脸库认出林知夏（相似度 0.79）' },
  { rel: 'DEMO-219 未寄出的信.mkv', mb: 5120, to: '人物/林知夏', level: 'medium', code: 'DEMO-219', why: '文件名里的片名与该目录已有影片同系列，没有识别到清晰人脸' },
  { rel: 'DEMO-230 夜航.mp4', mb: 2970, to: '人物/周以宁', level: 'high', code: 'DEMO-230', face: '周以宁', why: '人脸库认出周以宁（相似度 0.81）' },
  { rel: 'DEMO-233 雨季日程.mp4', mb: 3450, to: '人物/周以宁', level: 'high', code: 'DEMO-233', why: 'NFO 里的演员是周以宁', sub: '内封中文字幕轨' },
  { rel: 'DEMO-241 旧城来客.mp4', mb: 4020, to: '人物/陈叙', level: 'medium', code: 'DEMO-241', why: '标题与该目录的命名习惯相近，建议看一眼再移入' },
  { rel: 'DEMO-302 雪线以上.mp4', mb: 4680, to: '人物/沈清和', level: 'high', code: 'DEMO-302', face: '沈清和', why: '人脸库认出沈清和，本次共 3 部，分类库里还没有对应目录' },
  { rel: 'DEMO-305 山谷回声.mp4', mb: 4110, to: '人物/沈清和', level: 'high', code: 'DEMO-305', face: '沈清和', why: '人脸库认出沈清和，本次共 3 部，分类库里还没有对应目录' },
  { rel: 'DEMO-311 长夜.mp4', mb: 3920, to: '人物/沈清和', level: 'medium', code: 'DEMO-311', why: 'NFO 里的演员是沈清和，画面里没有识别到清晰人脸' },
  { rel: '相机导出/雪山徒步_0412.jpg', mb: 11, to: '旅行/雪山', level: 'medium', why: '画面是雪线与山脊，与「旅行」下的其他子目录都不接近，建议新建' },
  { rel: '相机导出/雪山徒步_0415.jpg', mb: 12, to: '旅行/雪山', level: 'medium', why: '与同批雪山照片同一地点拍摄' },
  { rel: '相机导出/雪山徒步_0416.jpg', mb: 12, to: '旅行/雪山', level: 'medium', why: '与同批雪山照片同一地点拍摄' },
  { rel: '相机导出/海岛日落_0231.jpg', mb: 9, to: '旅行/海岛', level: 'high', why: '画面内容与「旅行/海岛」最接近，领先第二名较多' },
  { rel: '相机导出/海岛日落_0232.jpg', mb: 9, to: '旅行/海岛', level: 'high', why: '画面内容与「旅行/海岛」最接近，领先第二名较多' },
  { rel: '相机导出/江边夜景_0107.jpg', mb: 8, to: '旅行/城市夜景', level: 'high', why: '画面内容与「旅行/城市夜景」最接近' },
  { rel: '相机导出/未命名_0088.jpg', mb: 7, to: '旅行/城市夜景', level: 'low', why: '画面偏暗，和「旅行/海岛」的得分只差一点' },
  { rel: '投影仪使用说明书.pdf', mb: 6, to: '文档/说明书', level: 'high', why: '文件名含「使用说明书」，与该目录已有内容一致' },
  { rel: '路由器快速安装指南.pdf', mb: 3, to: '文档/说明书', level: 'medium', why: '安装指南与说明书相近，目录里有 5 份同类文件' },
  { rel: '短片/剪影练习_中字.mp4', mb: 420, to: '短片/中字', level: 'high', why: '文件名标有「中字」', sub: '画面硬字幕(中字)' },
  { rel: 'DEMO-407 第七码头.mp4', mb: 4530, level: 'review', code: 'DEMO-407', why: '只认出番号，本地资料里没有对应人物', next: '人物/顾南星', web: true },
  { rel: 'DEMO-412 归途.mp4', mb: 3610, level: 'review', code: 'DEMO-412', why: '只认出番号，本地资料里没有对应人物', next: '人物/陈叙', web: true },
  { rel: 'DEMO-418 白昼.mp4', mb: 3740, level: 'review', code: 'DEMO-418', why: '两位人物的相似度接近，无法确定归到哪一边', next: '人物/周以宁' },
  { rel: 'movie_final_v3_重新导出.mp4', mb: 1890, level: 'review', why: '文件名没有可用信息，也没有识别到已知人物', next: '短片' },
  { rel: '屏幕录制 2026-12-18 214503.mp4', mb: 96, level: 'review', why: '屏幕录制在分类库里没有合适的位置' },
]

const FOLDER_SEEDS: Seed[] = [
  { rel: '林知夏 合集', mb: 38400, files: 14, to: '人物/林知夏', level: 'high', face: '林知夏', why: '14 个文件里有 11 个认出林知夏' },
  { rel: '沈清和 2026', mb: 21600, files: 9, to: '人物/沈清和', level: 'high', face: '沈清和', why: '9 个文件里有 7 个认出沈清和，分类库里还没有对应目录' },
  { rel: '相机导出', mb: 5230, files: 214, to: '旅行/雪山', level: 'medium', why: '多数照片是雪山与徒步，夹杂少量其他地点' },
  { rel: '设备说明书', mb: 160, files: 23, to: '文档/说明书', level: 'high', why: '文件夹名与内容都是说明书' },
  { rel: '新建文件夹 (3)', mb: 870, files: 31, level: 'review', why: '内容很杂，没有明显的主题', next: '短片' },
]

/** 演示移动失败：文件被占用 */
const LOCKED = 'DEMO-233 雨季日程.mp4'
const BLANK: IntakeState = {
  hasSession: false, sourceRoot: SOURCE, targetRoot: TARGET, mode: 'files', useFaceLink: true, plans: [], categories: [], chatHistory: [],
  rules: [], hasPending: false, pendingSummary: '', faceLinkedCount: 0, summary: '',
}

export function createIntakeMock({ wait, say, begin, cancelled, moved }: Tools) {
  let state = structuredClone(BLANK)
  /** 待确认方案：条目编号 → 新去向 */
  let pending = new Map<number, string>()
  let known = new Map<string, number>()

  const snapshot = () => structuredClone(state)
  const exists = (rel: string) => known.has(rel)
  const seedOf = (plan: IntakePlanItem) => [...SEEDS, ...FOLDER_SEEDS].find((s) => s.rel === plan.relPath)
  const categories = (): IntakeCategoryItem[] => [...known].map(([relPath, count]) => ({
    path: `${state.targetRoot}\\${relPath.replace(/\//g, '\\')}`, relPath, name: relPath.split('/').at(-1)!, count,
  }))
  const route = (plan: IntakePlanItem, rel: string, patch: Partial<IntakePlanItem>) => Object.assign(plan, {
    targetRel: rel, targetDir: rel && `${state.targetRoot}\\${rel.replace(/\//g, '\\')}`, createDir: !!rel && !exists(rel), ...patch,
  })
  const reply = (role: IntakeChatMessage['role'], content: string) =>
    state.chatHistory.push({ role, content, timestamp: new Date().toISOString() })
  const count = (match: (p: IntakePlanItem) => boolean) => state.plans.filter(match).length

  const applyPending = (overwriteManual: boolean) => {
    let changed = 0
    for (const plan of state.plans) {
      const rel = pending.get(plan.id)
      if (!rel || (plan.manual && !overwriteManual)) continue
      route(plan, rel, { confidence: 'high', manual: false, selected: true, reason: '按你确认的策略归类' })
      changed++
    }
    state.rules.push({ id: `rule-${state.rules.length + 1}-${Date.now()}`, description: '按人物名归类，查不到人物的归入短片', targetRel: '人物', ruleType: '分拣策略' })
    pending = new Map()
    Object.assign(state, { hasPending: false, pendingSummary: '' })
    reply('system', `已应用方案，更新 ${changed} 项`)
  }

  const api: IntakeApi = {
    async intakeState() {
      await wait(120)
      return snapshot()
    },

    async runIntakePlan({ sourceRoot, targetRoot, mode = 'files', useFaceLink = true }) {
      begin()
      const seeds = mode === 'files' ? SEEDS : FOLDER_SEEDS
      const steps = ['正在读取目标分类库的目录与命名习惯', ...(useFaceLink ? ['正在比对人脸库'] : []),
        ...seeds.map((s, i) => `分析待入库内容 ${i + 1}/${seeds.length} ${s.rel}`)]
      for (const step of steps) {
        say(step)
        await wait(step.startsWith('正在') ? 450 : 70)
        if (cancelled()) throw new Error('已取消')
      }
      // 与后端一致：目录和分拣方式没变时保留人工指定
      const kept = state.sourceRoot === sourceRoot && state.targetRoot === targetRoot && state.mode === mode ? state.plans.filter((p) => p.manual) : []
      known = new Map(CATEGORIES)
      pending = new Map()
      state = { ...structuredClone(BLANK), hasSession: true, sourceRoot, targetRoot, mode, useFaceLink }
      state.categories = categories()
      state.plans = seeds.map((s, i) => {
        const face = useFaceLink ? s.face : undefined
        const plan: IntakePlanItem = {
          id: i + 1, sourcePath: `${sourceRoot}\\${s.rel.replace(/\//g, '\\')}`, relPath: s.rel, name: s.rel.split('/').at(-1)!, isDir: !!s.files,
          size: s.mb * 1024 * 1024, fileCount: s.files ?? 1, targetDir: '', targetRel: '', createDir: false, confidence: s.level, reason: s.why,
          selected: false, manual: false, code: s.code, faceActor: face, subtitleStatus: s.sub,
        }
        const old = kept.find((p) => p.relPath === s.rel)
        return old ? { ...old, id: i + 1 } : route(plan, s.to ?? '', { selected: s.level === 'high' })
      })
      state.faceLinkedCount = count((p) => !!p.faceActor)
      state.rules = [{ id: 'rule-demo', description: '文件名含「说明书」的归入 文档/说明书', targetRel: '文档/说明书', ruleType: '关键词' }]
      state.summary = `已分析 ${state.plans.length} 项：高置信 ${count((p) => p.confidence === 'high')}，待复核 ${count((p) => !p.targetDir)}，人脸命中 ${state.faceLinkedCount}`
      return snapshot()
    },

    async runIntakeChat({ message, advisorModel = 'qwen4', allowWeb, checkHardsub, applyImmediately }) {
      begin()
      const who = advisorModel === 'qwen4' ? 'Qwen4-35B 军师' : 'Chat4B'
      const pause = advisorModel === 'qwen4' ? 700 : 350
      for (const step of [`${who} 正在理解你的策略`, `${who} 正在推演分拣结果`]) {
        say(step)
        await wait(pause)
        if (cancelled()) return { ok: false, reply: '', state: snapshot(), error: '已取消' }
      }
      reply('user', message)
      let text: string
      let webBlocked: Array<{ source: string; reason: string }> | undefined
      if (/字幕/.test(message)) {
        const videos = state.plans.filter((p) => /\.(mp4|mkv)$/i.test(p.name) && !p.subtitleStatus)
        for (const [i, plan] of videos.entries()) {
          say(`检测视频字幕 ${i + 1}/${videos.length} ${plan.name}`)
          await wait(90)
          plan.subtitleStatus = checkHardsub ? (plan.id % 3 ? '无字幕' : '画面硬字幕(中字)') : (plan.id % 4 ? '未发现外挂或内封字幕' : '内封中文字幕轨')
        }
        text = `检查了 ${videos.length} 个没有字幕标记的视频，结果已标在左侧条目上。${checkHardsub ? '这次包含画面抽帧。' : '这次只看了外挂和内封字幕，要识别烧录在画面里的字幕，请打开「检测视频字幕」。'}`
      } else if (/只.*高置信/.test(message)) {
        for (const plan of state.plans) plan.selected = plan.confidence === 'high' && !!plan.targetDir
        text = `已只勾选高置信度条目，共 ${count((p) => p.selected)} 项。没有移动任何文件。`
      } else if (/归类|归到|改派|番号|目录/.test(message)) {
        pending = new Map(state.plans.flatMap((p) => {
          const seed = seedOf(p)
          return seed?.next && !p.targetDir && (!seed.web || allowWeb) ? [[p.id, seed.next] as const] : []
        }))
        const offline = allowWeb ? 0 : count((p) => !p.targetDir && !!seedOf(p)?.web)
        if (allowWeb) webBlocked = [{ source: 'Tavily', reason: '没有配置 Key，已改用 Serper' }]
        const lines = [...pending].map(([id, rel]) => `${state.plans.find((p) => p.id === id)!.name} → ${rel}`)
        state.hasPending = pending.size > 0
        state.pendingSummary = pending.size ? `将更新 ${pending.size} 项的去向，不新建目录：\n${lines.join('\n')}` : ''
        text = `${pending.size ? `我把 ${pending.size} 个待复核条目排好了去向，请在下面核对后再应用。` : '按这个策略，没有需要调整的条目。'}${offline ? `\n另有 ${offline} 个只有番号的条目需要联网才能查到人物，打开「允许联网查番号」后可以再试一次。` : ''}\n少于 3 次的人物不会单独建目录。`
      } else {
        text = `现在共 ${state.plans.length} 项，已勾选 ${count((p) => p.selected)} 项，还有 ${count((p) => !p.targetDir)} 项没有去向。\n告诉我归类的原则就行，例如按人物、按拍摄地点，或指定某几项放到哪里。`
      }
      reply('assistant', text)
      const appliedRulesCount = applyImmediately && state.hasPending ? 1 : 0
      if (appliedRulesCount) applyPending(false)
      return { ok: true, reply: text, state: snapshot(), pendingSummary: state.pendingSummary, webBlocked, appliedRulesCount }
    },

    async applyIntakePending({ overwriteManual = false }) {
      await wait(250)
      applyPending(overwriteManual)
      return snapshot()
    },

    async updateIntakePlans({ toggleIds = [], reassign, removeRuleId }) {
      await wait(150)
      for (const { id, selected } of toggleIds) {
        const plan = state.plans.find((p) => p.id === id)
        if (plan) plan.selected = selected && !!plan.targetDir
      }
      if (reassign) {
        const root = pathKey(state.targetRoot)
        if (!pathKey(reassign.targetDir).startsWith(`${root}\\`)) throw new Error('目标目录不在分类库内')
        const rel = reassign.targetDir.slice(state.targetRoot.length + 1).replace(/\\/g, '/')
        for (const plan of state.plans.filter((p) => reassign.ids.includes(p.id))) {
          route(plan, rel, { confidence: 'manual', manual: true, selected: true, reason: reassign.reason || '人工指定' })
        }
      }
      if (removeRuleId) state.rules = state.rules.filter((r) => r.id !== removeRuleId)
      return snapshot()
    },

    async executeIntakePlans() {
      begin()
      const chosen = state.plans.filter((p) => p.selected)
      const errors: Array<{ source: string; error: string }> = []
      const createdDirs: string[] = []
      const done = new Set<number>()
      for (const [i, plan] of chosen.entries()) {
        if (cancelled()) break
        say(`入库 ${i + 1}/${chosen.length} ${plan.relPath}`)
        await wait(180)
        if (plan.relPath === LOCKED) {
          errors.push({ source: plan.sourcePath, error: '文件正被其他程序使用' })
          continue
        }
        if (!exists(plan.targetRel)) createdDirs.push(plan.targetRel)
        known.set(plan.targetRel, (known.get(plan.targetRel) ?? 0) + plan.fileCount)
        done.add(plan.id)
        moved(plan)
      }
      state.plans = state.plans.filter((p) => !done.has(p.id)).map((p) => ({ ...p, selected: false, createDir: !!p.targetRel && !exists(p.targetRel) }))
      state.categories = categories()
      state.faceLinkedCount = count((p) => !!p.faceActor)
      const skipped = chosen.length - done.size - errors.length
      const summary = `移入 ${done.size} 项，失败 ${errors.length} 项，未处理 ${skipped} 项`
      reply('system', summary)
      return { ok: !errors.length && !skipped, moved: done.size, failed: errors.length, skipped, createdDirs, summary, logPath: LOG, errors, state: snapshot() }
    },

    async resetIntakeSession() {
      await wait(150)
      pending = new Map()
      state = { ...structuredClone(BLANK), sourceRoot: state.sourceRoot, targetRoot: state.targetRoot }
      return snapshot()
    },
  }

  return {
    api,
    /** 按路径找待入库的条目，用来画缩略图与预览 */
    find: (path: string) => state.plans.find((p) => p.sourcePath === path && !p.isDir),
  }
}
