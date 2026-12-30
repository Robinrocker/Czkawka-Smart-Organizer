import { BookOpenText, CalendarSearch, Captions, Eraser, FileSearch, RefreshCw, ScanEye, Zap, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useDismiss } from '../hooks/useDismiss'
import { IDENTIFY_LIMIT, webHint } from '../lib/identify'
import { api } from '../lib/ipc'
import { NO_SUBTITLE_SOURCE, subtitleOptions, type SubtitlePrefs } from '../lib/subtitles'
import { cx, fmt, loadPref, savePref } from '../lib/utils'
import type { SearchParams, TagTaskKind, TaskScope } from '../types'
import { Button, ThresholdField } from './ui'
import { WebOption } from './WebOption'

const DEFAULT_SCORE = 0.38
/** 引擎改为去偏评分后旧阈值不再适用，换一个键，避免沿用以前保存的 0.22 */
const SCORE_PREF = 'minScore.v2'
/** 逐个推理的任务超过这个数量时，提醒耗时 */
const SLOW_FROM = 100
/** 勾选「重补过短剧情」时，少于这个字数的剧情会重新补全 */
const MIN_PLOT_CHARS = 60

/** compact：窗口较窄时顶栏只显示图标 */
const COPY: Record<TagTaskKind, { label: string; icon: LucideIcon; start: string; note: string; compact?: boolean }> = {
  auto_tag: {
    label: '一键向量秒打标', icon: Zap, start: '开始打标',
    note: '只更新「向量自动」标签，其它来源不变。',
  },
  vlm_tag: {
    label: 'Chat4B 精打标', icon: ScanEye, start: '开始精打标',
    note: '本地 Chat4B 逐个看图，写入画面描述与视觉标签。',
  },
  enrich_plot: {
    label: '查番号生成剧情', icon: BookOpenText, start: '开始生成',
    note: '仅处理视频：优先读取本地 NFO；已有剧情的直接沿用，不重复生成。',
  },
  media_identify: {
    label: '反查识别', icon: FileSearch, start: '开始反查',
    note: `仅处理视频，单次最多 ${IDENTIFY_LIMIT} 个。无番号视频：开启联网与 AVScan 时先多帧反查，未命中再用人脸库现场认人；未开启时直接现场认人。之后再看画面文字与联网候选。只给出候选，采纳后才写入数据库。`,
  },
  subtitle_generate: {
    label: '字幕', icon: Captions, start: '获取 / 生成字幕', compact: true,
    note: '仅处理视频：字幕保存在视频旁边，已有外挂字幕的默认跳过。',
  },
}

export interface TaskOptions {
  minScore?: number
  allowWeb?: boolean
  useAvscan?: boolean
  minPlotChars?: number
  localFallback?: boolean
  force?: boolean
  localWhisper?: boolean
  translateZh?: boolean
  overwrite?: boolean
  checkEmbedded?: boolean
  checkHardsub?: boolean
}

export interface TaskContext {
  /** 当前筛选条件，用来核对「全部筛选结果」的数量 */
  params: SearchParams
  /** 已选文件数，与其中的视频数 */
  selected: number
  selectedVideos: number
  /** 已进入「选择全部筛选结果」模式 */
  allMatched: boolean
  filtered: boolean
  scopeLabel: string
  allowWeb: boolean
  webReady: boolean
  onAllowWeb(value: boolean): void
  /** 查不到或无番号时改用本地音画生成，右键菜单与多选浮条同样遵循 */
  localFallback: boolean
  onLocalFallback(value: boolean): void
  /** 反查会发送演员名与关键词，联网开关单独记 */
  identifyWeb: boolean
  onIdentifyWeb(value: boolean): void
  /** 反查时先用 AVScan 以帧搜番，不需要搜索 Key；仅在允许联网时生效 */
  useAvscan: boolean
  onUseAvscan(value: boolean): void
  /** 获取字幕的方式，详情栏的单部生成同样遵循 */
  subtitle: SubtitlePrefs
  onSubtitle(prefs: SubtitlePrefs): void
  onOpenSettings(): void
  onRun(kind: TagTaskKind, scope: TaskScope, options: TaskOptions): void
  /** 清理当前目录范围内的「向量自动」标签 */
  onClearAuto(): void
  /** 规范化当前目录范围内的剧情、视觉与 NFO 标签 */
  onNormalizeTags(): void
  /** 补全缺少的发行年份，范围与浮层里选择的一致；allowWeb 时本地查不到的再联网 */
  onBackfillYears(scope: TaskScope, allowWeb: boolean): void
  /** 刷新字幕与有码 / 无码状态，范围与浮层里选择的一致；完全离线 */
  onScanAttributes(scope: TaskScope, options: Required<Pick<TaskOptions, 'checkEmbedded' | 'checkHardsub'>>): void
}

interface TaskButtonProps extends TaskContext {
  kind: TagTaskKind
  primary?: boolean
  disabled: boolean
}

export function TaskButton({ kind, primary, disabled, ...ctx }: TaskButtonProps) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDismiss(open, box, setOpen)
  const { label, icon, compact } = COPY[kind]
  return (
    <div ref={box} className="relative">
      <Button variant={primary ? 'primary' : 'soft'} icon={icon} disabled={disabled} aria-expanded={open} aria-label={compact ? label : undefined} title={compact ? '联网搜字幕、用本地 Whisper 生成，或刷新字幕与有码/无码状态' : undefined}
        onClick={() => setOpen(!open)} className="max-[1240px]:!px-2">
        {compact ? <span className="max-[1339px]:hidden">{label}</span> : label}
      </Button>
      {open && !disabled && <TaskPopover kind={kind} {...ctx} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** undefined 表示正在统计，null 表示统计失败（不阻止执行）。 */
type Count = number | null | undefined

function useCount(params: SearchParams, videoOnly: boolean): Count {
  const [state, setState] = useState<{ params: SearchParams; count: number | null }>()
  const none = videoOnly && params.fileType === 'image'
  useEffect(() => {
    if (none) return
    let live = true
    api.search({ ...params, ...(videoOnly && { fileType: 'video' }), limit: 0, offset: 0 }).then(
      ({ total }) => live && setState({ params, count: total }),
      () => live && setState({ params, count: null }),
    )
    return () => {
      live = false
    }
  }, [params, videoOnly, none])
  if (none) return 0
  return state?.params === params ? state.count : undefined
}

function TaskPopover({ kind, onClose, ...ctx }: TaskContext & { kind: TagTaskKind; onClose(): void }) {
  const { note, start } = COPY[kind]
  const plot = kind === 'enrich_plot'
  const identify = kind === 'media_identify'
  const subtitle = kind === 'subtitle_generate'
  const videoOnly = plot || identify || subtitle
  const subtitleTask = subtitle ? subtitleOptions(ctx.subtitle, ctx.webReady) : null
  const noSource = subtitle && !subtitleTask
  // 会替换用户已有的文件，每次打开都从关闭开始
  const [overwrite, setOverwrite] = useState(false)
  const [scope, setScope] = useState<TaskScope>(() =>
    ctx.allMatched ? 'matched' : ctx.selected ? 'selected' : ctx.filtered ? 'matched' : 'roots')
  const [score, setScore] = useState(() => loadPref(SCORE_PREF, DEFAULT_SCORE))
  const [redoShort, setRedoShort] = useState(false)
  // 联网会耗搜索额度，每次打开都从关闭开始
  const [yearWeb, setYearWeb] = useState(false)
  const [checkEmbedded, setCheckEmbedded] = useState(true)
  const [checkHardsub, setCheckHardsub] = useState(false)
  const { roots } = ctx.params
  const [whole] = useState<SearchParams>(() =>
    ({ roots, includeTags: [], excludeTags: [], matchAllTags: true, query: '', fileType: 'all' }))
  const counts: Record<TaskScope, Count> = {
    selected: videoOnly ? ctx.selectedVideos : ctx.selected,
    matched: useCount(ctx.params, videoOnly),
    roots: useCount(whole, videoOnly),
  }
  const count = counts[scope]
  const unit = videoOnly ? '部视频' : '项'
  const tooMany = identify && !!count && count > IDENTIFY_LIMIT

  const run = () => {
    onClose()
    if (kind === 'auto_tag') savePref(SCORE_PREF, score)
    ctx.onRun(kind, scope, {
      ...(kind === 'auto_tag' && { minScore: score }),
      ...(plot && { allowWeb: ctx.allowWeb }),
      ...(identify && { allowWeb: ctx.identifyWeb, useAvscan: ctx.useAvscan }),
      ...(plot && redoShort && { minPlotChars: MIN_PLOT_CHARS }),
      ...(plot && ctx.localFallback && { localFallback: true }),
      ...(subtitleTask && { ...subtitleTask, overwrite }),
    })
  }

  const openSettings = () => {
    onClose()
    ctx.onOpenSettings()
  }

  return (
    <div role="dialog" aria-label={COPY[kind].label} className={cx('pop-in absolute right-0 top-10 z-40 max-h-[calc(100vh-65px)] overflow-y-auto rounded-xl bg-raised p-4 shadow-pop', plot ? 'w-[440px]' : subtitle ? 'w-[400px]' : 'w-80')}>
      <ScopePicker value={scope} counts={counts} unit={unit} scopeLabel={ctx.scopeLabel} onChange={setScope} />
      {kind === 'auto_tag' && (
        <div className="mt-3 border-t border-line pt-3">
          <ThresholdField label="匹配阈值" value={score} fallback={DEFAULT_SCORE} min={0.1} max={0.6}
            low="标签更多" high="更严格" onChange={setScore} />
        </div>
      )}
      {plot && (
        <div className="mt-3 border-t border-line pt-3">
          <WebOption label="允许联网查番号" hint="优先聚合 JavDB / MissAV / 123AV 的女优与站点标签，不足再自动全网回退；走已配置的 Serper / Tavily API，只发送番号本身"
            checked={ctx.allowWeb} ready={ctx.webReady} onChange={ctx.onAllowWeb} onOpenSettings={openSettings} />
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={redoShort} onChange={(e) => setRedoShort(e.target.checked)} className="mt-[3px] accent-accent" />
            <span>重补过短剧情（不足 {MIN_PLOT_CHARS} 字）<span className="block text-xs text-muted">已有完整剧情仍自动跳过，不重复扣额度</span></span>
          </label>
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={ctx.localFallback} onChange={(e) => ctx.onLocalFallback(e.target.checked)} className="mt-[3px] accent-accent" />
            <span>查不到或无番号时，用本地音画生成详细剧情与 Tag<span className="block text-xs text-muted">最多抽取 360 帧（12 段低清分镜）+ 字幕/本地语音对白，由本地模型综合生成（不耗联网额度，保留人工锁定项）</span></span>
          </label>
        </div>
      )}
      {identify && (
        <div className="mt-3 border-t border-line pt-3">
          <WebOption label="允许联网反查候选" hint={webHint(ctx.useAvscan)}
            checked={ctx.identifyWeb} ready={ctx.webReady || ctx.useAvscan} onChange={ctx.onIdentifyWeb} onOpenSettings={openSettings}
            note={ctx.webReady ? undefined : '未配置搜索 Key 时仅对视频启用免费 AVScan 搜番；配置 Key 后可同时补全片名与演员。'} />
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={ctx.useAvscan} onChange={(e) => ctx.onUseAvscan(e.target.checked)} className="mt-[3px] accent-accent" />
            <span>优先使用 AVScan 多帧搜番（免费免 Key，4 帧交叉投票）<span className="block text-xs text-muted">
              仅用于没有番号的视频，画面上传到 avscan.cc{ctx.useAvscan && !ctx.identifyWeb && <b className="font-medium text-src-plot">；勾选上面的「允许联网反查候选」后才会生效</b>}
            </span></span>
          </label>
        </div>
      )}
      {subtitle && (
        <div className="mt-3 border-t border-line pt-3">
          <WebOption label="优先联网搜字幕（仅发番号）" hint="走已配置的 Serper / Tavily API，不发送文件名与路径"
            checked={ctx.subtitle.web} ready={ctx.webReady} missing="未配搜索 Key，仅可用本地 Whisper 生成。"
            onChange={(web) => ctx.onSubtitle({ ...ctx.subtitle, web })} onOpenSettings={openSettings} />
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={ctx.subtitle.whisper} onChange={(e) => ctx.onSubtitle({ ...ctx.subtitle, whisper: e.target.checked })} className="mt-[3px] accent-accent" />
            <span>无网字时本地 Whisper 语音生成字幕<span className="block text-xs text-muted">在本机听写对白，不上传音频</span></span>
          </label>
          <label className={cx('mt-2 flex items-start gap-2', !ctx.subtitle.whisper && 'text-muted')}>
            <input type="checkbox" checked={ctx.subtitle.whisper && ctx.subtitle.translate} disabled={!ctx.subtitle.whisper}
              onChange={(e) => ctx.onSubtitle({ ...ctx.subtitle, translate: e.target.checked })} className="mt-[3px] accent-accent" />
            <span>非中文字幕由本地 AI 翻成中文{!ctx.subtitle.whisper && <span className="block text-xs text-muted">开启本地 Whisper 后生效</span>}</span>
          </label>
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="mt-[3px] accent-accent" />
            <span>覆盖已有外挂字幕</span>
          </label>
          {noSource && <p role="alert" className="mt-2 text-xs text-src-plot">{NO_SUBTITLE_SOURCE}。</p>}
        </div>
      )}
      <p className="mt-3 text-xs text-muted">{note}</p>
      {tooMany && (
        <p role="status" className="mt-1.5 text-xs text-src-plot">当前范围有 {fmt(count)} 部视频，超过单次上限 {IDENTIFY_LIMIT} 个，请勾选部分视频或缩小筛选范围。</p>
      )}
      {!identify && kind !== 'auto_tag' && !!count && count > SLOW_FROM && (
        <p className="mt-1.5 text-xs text-src-plot">数量较多，会逐个处理很久；可随时取消，已完成的结果会保留。</p>
      )}
      <Button variant="primary" disabled={count === 0 || count === undefined || tooMany || noSource} onClick={run} className="mt-3 w-full">
        {start}{count ? `（${fmt(count)} ${unit}）` : ''}
      </Button>
      {kind === 'auto_tag' && (
        <ConfirmAction label="清理自动标签" confirm="确认清理" danger onConfirm={() => {
          onClose()
          ctx.onClearAuto()
        }}>
          将删除当前目录范围（<b className="font-semibold text-fg">{ctx.scopeLabel}</b>）内的全部「向量自动」标签，可重新打标生成。
          手动、剧情、视觉与 NFO 标签都不会删除。
        </ConfirmAction>
      )}
      {plot && (
        <div role="group" aria-label="补全发行年份" className="mt-3 border-t border-line pt-3">
          <WebOption label="本地/缓存无结果时联网补查（仅发番号）" missing="仅使用零额度本地 NFO 与历史缓存。"
            checked={yearWeb} ready={ctx.webReady} onChange={setYearWeb} onOpenSettings={openSettings} />
          <Button icon={CalendarSearch} disabled={!count && count !== null} className="mt-2 w-full" onClick={() => {
            onClose()
            ctx.onBackfillYears(scope, yearWeb && ctx.webReady)
          }}>
            批量补全发行年份{count ? `（${fmt(count)} ${unit}）` : ''}
          </Button>
          <p className="mt-1.5 text-xs text-muted">只补缺少年份的视频，不动已有剧情、演员、标签和人工锁定</p>
        </div>
      )}
      {subtitle && (
        <div role="group" aria-label="刷新字幕与有码/无码状态" className="mt-3 border-t border-line pt-3">
          <p className="font-medium">刷新字幕与有码/无码状态</p>
          <label className="mt-1.5 flex items-start gap-2">
            <input type="checkbox" checked={checkEmbedded} onChange={(e) => setCheckEmbedded(e.target.checked)} className="mt-[3px] accent-accent" />
            <span>检测内封字幕轨</span>
          </label>
          <label className="mt-1.5 flex items-start gap-2">
            <input type="checkbox" checked={checkHardsub} onChange={(e) => setCheckHardsub(e.target.checked)} className="mt-[3px] accent-accent" />
            <span>抽 24 帧 OCR 检测画面硬字幕<span className="text-xs text-muted">（较慢，约 1.5 秒/部）</span></span>
          </label>
          <Button icon={RefreshCw} disabled={!count && count !== null} className="mt-2 w-full" title="完全离线，不需要搜索 Key" onClick={() => {
            onClose()
            ctx.onScanAttributes(scope, { checkEmbedded, checkHardsub })
          }}>
            刷新字幕与码制状态{count ? `（${fmt(count)} ${unit}）` : ''}
          </Button>
          {!checkHardsub && <p className="mt-1.5 text-xs text-muted">不做硬字幕 OCR 时由 v4.0 原生引擎直接处理，无需启动 AI 环境</p>}
        </div>
      )}
      {plot && (
        <ConfirmAction label="规范化清洗旧标签" confirm="开始清洗" onConfirm={() => {
          onClose()
          ctx.onNormalizeTags()
        }}>
          将当前目录范围（<b className="font-semibold text-fg">{ctx.scopeLabel}</b>）内的已有剧情/视觉/NFO 标签按 JavDB/MissAV 风格标准词典合并繁简同义词、清理 AI 空泛词；
          <b className="font-semibold text-fg">绝不修改手动标签</b>，由 v4.0 原生引擎在本机快速完成，不耗联网额度。
        </ConfirmAction>
      )}
    </div>
  )
}

/** 浮层底部的标签维护操作：只看目录范围，与上面选择的执行范围无关，确认时用 children 写明。 */
function ConfirmAction({ label, confirm, danger, children, onConfirm }: {
  label: string
  confirm: string
  danger?: boolean
  children: ReactNode
  onConfirm(): void
}) {
  const [asking, setAsking] = useState(false)
  return (
    <div className="mt-3 border-t border-line pt-2">
      {asking ? (
        <div role="alertdialog" aria-label={label}>
          <p className="pt-1 text-xs text-muted">{children}</p>
          <div className="mt-2.5 flex gap-2">
            <Button autoFocus onClick={() => setAsking(false)} className="flex-1">取消</Button>
            <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} className={cx('flex-1', danger && 'bg-danger/10')}>{confirm}</Button>
          </div>
        </div>
      ) : (
        <Button variant="ghost" icon={Eraser} onClick={() => setAsking(true)} className="w-full">{label}</Button>
      )}
    </div>
  )
}

function ScopePicker({ value, counts, unit, scopeLabel, onChange }: {
  value: TaskScope
  counts: Record<TaskScope, Count>
  unit: string
  scopeLabel: string
  onChange(scope: TaskScope): void
}) {
  const name = useId()
  const rows: Array<{ scope: TaskScope; label: ReactNode }> = [
    { scope: 'selected', label: '选中项' },
    { scope: 'matched', label: '全部筛选结果' },
    { scope: 'roots', label: <>当前目录范围<span className="ml-1.5 text-xs text-faint">{scopeLabel}</span></> },
  ]
  return (
    <fieldset>
      <legend className="mb-1.5 font-medium">执行范围</legend>
      {rows.map(({ scope, label }) => {
        const count = counts[scope]
        return (
          <label key={scope} className={cx('flex h-8 items-center gap-2 rounded-lg px-2',
            value === scope ? 'bg-accent/[0.12]' : 'hover:bg-hover', count === 0 && 'opacity-45')}>
            <input type="radio" name={name} checked={value === scope} disabled={count === 0} onChange={() => onChange(scope)} className="accent-accent" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="text-xs tabular-nums text-muted">
              {count === undefined ? '统计中…' : count === null ? '数量未知' : `${fmt(count)} ${unit}`}
            </span>
          </label>
        )
      })}
    </fieldset>
  )
}
