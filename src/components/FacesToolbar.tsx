import { ChevronDown, Eraser, Globe, ImageUp, RefreshCw, ScanFace, ScanSearch, Search, Trash2, UserRoundPen, UserRoundPlus, UserRoundX, UsersRound, Waypoints, type LucideIcon } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { AiTaskState } from '../hooks/useAiTask'
import { useDismiss } from '../hooks/useDismiss'
import { useFindKey } from '../hooks/useFindKey'
import { usePref } from '../hooks/usePref'
import { CLUSTER_THRESHOLD, DUPLICATE_SIM } from '../lib/faces'
import { cx, fmt } from '../lib/utils'
import type { AppConfig, ClearFaceMode } from '../types'
import { EnrollOptions, type EnrollRequest } from './EnrollOptions'
import { ScopeButton } from './ScopeButton'
import { TaskProgress } from './TaskProgress'
import { Button, Modal, Segmented, ThresholdField } from './ui'
import { WebOption } from './WebOption'

interface FacesToolbarProps {
  config: AppConfig
  ai: AiTaskState
  query: string
  threshold: number
  refreshing: boolean
  /** 系统选图框打开中，或正在清理 */
  blocked: boolean
  unnamedOnly: boolean
  femaleOnly: boolean
  autoName: boolean
  webReady: boolean
  /** 上次查同人还没处理的候选对数 */
  duplicatesLeft: number
  onUnnamedOnly(value: boolean): void
  onFemaleOnly(value: boolean): void
  onAutoName(value: boolean): void
  onSaveConfig(config: AppConfig): Promise<boolean>
  onQuery(query: string): void
  onScan(): void
  onEnroll(request: EnrollRequest): void
  onNameAll(allowWeb: boolean): void
  onFetchAvatars(overwrite: boolean): void
  onFetchProfiles(overwrite: boolean): void
  onFindDuplicates(minSim: number, allowWeb: boolean): void
  onShowDuplicates(): void
  onRefreshCovers(): void
  onClear(mode: ClearFaceMode): void
  onOpenSettings(): void
  onRecluster(threshold: number): void
  onSearchByFace(): void
  onRefresh(): void
  onCancel(): void
}

/** 窄窗口里收紧按钮，整组仍能排在一行 */
const COMPACT = 'max-[1180px]:px-2'
const CHEVRON = '-mr-1 max-[1480px]:hidden'

export function FacesToolbar(p: FacesToolbarProps) {
  const busy = !!p.ai.running || p.blocked
  const searchRef = useRef<HTMLInputElement>(null)
  useFindKey(searchRef)
  return (
    <header className="glass relative z-30 border-b border-line">
      <div className="flex min-h-[58px] flex-wrap items-center gap-2 px-4 py-2.5">
        <h1 className="sr-only">人物人脸</h1>
        <ScopeButton config={p.config} onSave={p.onSaveConfig} />
        <div className="relative min-w-[110px] max-w-[260px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-[9px] text-faint" aria-hidden />
          <input ref={searchRef} type="search" value={p.query} aria-label="搜索人物名或个人特点" title="按人物名或个人特点搜索，多个词用空格隔开" placeholder="名字或特点" spellCheck={false}
            onChange={(e) => p.onQuery(e.target.value)} className="field h-8 pl-8" />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-[1180px]:gap-1">
          <PopButton alignLeft label="演员极速建档" icon={UserRoundPlus} disabled={busy}>
            {(close) => <EnrollOptions onRun={(request) => {
              close()
              p.onEnroll(request)
            }} />}
          </PopButton>
          <PopButton primary alignLeft label="扫描人脸" icon={ScanFace} disabled={busy}>
            {(close) => <ScanOptions {...p} onScan={() => {
              close()
              p.onScan()
            }} />}
          </PopButton>
          <PopButton label="自动命名" icon={UserRoundPen} disabled={busy}>
            {(close) => (
              <AutoNameOptions webReady={p.webReady} onOpenSettings={p.onOpenSettings} onRun={(allowWeb) => {
                close()
                p.onNameAll(allowWeb)
              }} />
            )}
          </PopButton>
          <PopButton label="联网补全" icon={Globe} disabled={busy}>
            {(close) => (
              <FetchOptions ready={p.webReady} onRun={(kind, overwrite) => {
                close()
                if (kind === 'avatar') p.onFetchAvatars(overwrite)
                else p.onFetchProfiles(overwrite)
              }} onOpenSettings={() => {
                close()
                p.onOpenSettings()
              }} />
            )}
          </PopButton>
          <PopButton label="查同人" icon={UsersRound} disabled={busy}>
            {(close) => (
              <DuplicateOptions webReady={p.webReady} left={p.duplicatesLeft} onRun={(minSim, allowWeb) => {
                close()
                p.onFindDuplicates(minSim, allowWeb)
              }} onShow={() => {
                close()
                p.onShowDuplicates()
              }} onOpenSettings={() => {
                close()
                p.onOpenSettings()
              }} />
            )}
          </PopButton>
          <ReclusterButton threshold={p.threshold} disabled={busy} onRun={p.onRecluster} />
          <Button icon={ScanSearch} className={COMPACT} disabled={busy} onClick={p.onSearchByFace} title="选一张照片，找出这个人出现过的图片和视频">以脸搜全库</Button>
          <ClearButton disabled={busy} onRefreshCovers={p.onRefreshCovers} onClear={p.onClear} />
          <Button variant="ghost" icon={RefreshCw} spin={p.refreshing} aria-label="刷新" title="刷新" onClick={p.onRefresh} />
        </div>
      </div>
      <TaskProgress running={p.ai.running} onCancel={p.onCancel} />
    </header>
  )
}

function PopButton({ label, icon, primary, alignLeft, disabled, children }: {
  label: string
  icon: LucideIcon
  primary?: boolean
  /** 靠左的按钮向右展开，窄窗口里浮层才不会超出左边 */
  alignLeft?: boolean
  disabled: boolean
  children(close: () => void): ReactNode
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDismiss(open, box, setOpen)
  return (
    <div ref={box} className="relative">
      <Button variant={primary ? 'primary' : 'soft'} icon={icon} className={COMPACT} disabled={disabled} aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}<ChevronDown size={14} className={cx(CHEVRON, primary ? 'opacity-70' : 'text-faint')} aria-hidden />
      </Button>
      {open && !disabled && (
        <div role="dialog" aria-label={label} className={cx('pop-in absolute top-10 z-40 w-80 rounded-xl bg-raised p-4 shadow-pop', alignLeft ? 'left-0' : 'right-0')}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

function ScanOptions(p: Pick<FacesToolbarProps, 'unnamedOnly' | 'femaleOnly' | 'autoName' | 'onUnnamedOnly' | 'onFemaleOnly' | 'onAutoName' | 'onScan'>) {
  return (
    <>
      <p className="font-medium">扫描图片与视频里的人脸</p>
      <label className="mt-3 flex items-start gap-2">
        <input type="checkbox" checked={p.unnamedOnly} onChange={(e) => p.onUnnamedOnly(e.target.checked)} className="mt-[3px] accent-accent" />
        <span>仅扫描无演员归属的视频<span className="block text-xs text-muted">自动跳过已有演员名的文件，专扫无名/无番号视频并优先匹配已知演员库。图片按同样规则处理</span></span>
      </label>
      <label className="mt-2 flex items-start gap-2">
        <input type="checkbox" checked={p.femaleOnly} onChange={(e) => p.onFemaleOnly(e.target.checked)} className="mt-[3px] accent-accent" />
        <span>仅保留女性人脸<span className="block text-xs text-muted">跳过判定为男性的人脸，判断不出性别的保留</span></span>
      </label>
      <label className="mt-2 flex items-start gap-2">
        <input type="checkbox" checked={p.autoName} onChange={(e) => p.onAutoName(e.target.checked)} className="mt-[3px] accent-accent" />
        <span>扫描后自动采用视频演员名<span className="block text-xs text-muted">只给未命名的人物起名，不联网</span></span>
      </label>
      <p className="mt-3 text-xs text-muted">处理当前目录范围，扫描过的文件会跳过。要按新选项重扫旧文件，请先在「清理」里清空人脸库。</p>
      <Button variant="primary" className="mt-3 w-full" onClick={p.onScan}>开始扫描</Button>
    </>
  )
}

function AutoNameOptions({ webReady, onOpenSettings, onRun }: { webReady: boolean; onOpenSettings(): void; onRun(allowWeb: boolean): void }) {
  // 联网每次单独确认，不记住上次的选择
  const [allowWeb, setAllowWeb] = useState(false)
  return (
    <>
      <p className="text-xs text-muted">
        根据所在文件的演员资料、文件夹名与文件名，给<b className="font-semibold text-fg">全库</b>未命名的人物起名，并同步到媒体库人物。已命名的保持不变，依据不足的会跳过。
      </p>
      <div className="mt-3 border-t border-line pt-3">
        <WebOption label="允许联网查番号辅助命名" hint="仅在本地没有依据时使用，只发送番号本身"
          checked={allowWeb} ready={webReady} onChange={setAllowWeb} onOpenSettings={onOpenSettings} />
      </div>
      <Button variant="primary" className="mt-3 w-full" onClick={() => onRun(allowWeb && webReady)}>开始自动命名</Button>
    </>
  )
}

type FetchKind = 'profile' | 'avatar'

const FETCH_TEXT: Record<FetchKind, { intro: string; overwrite: string; hint: string; run: string }> = {
  profile: {
    intro: '从公开资料中查找出生年份、身高、三围与 Cup，补全演员档案。',
    overwrite: '覆盖已补全项',
    hint: '重查已有身高或 Cup 的人物并以新值替换；人工锁定的档案始终保留',
    run: '开始补全档案',
  },
  avatar: {
    intro: '找到高清头像后，由本地人脸模型核对本人正脸，再锁定封面。',
    overwrite: '覆盖已锁定的头像',
    hint: '连同手动选定的封面一起替换；不勾选则跳过这些人物',
    run: '开始获取头像',
  },
}

/** 档案与头像都按演员名联网查找，收在同一个浮层里，窄窗口的工具栏才排得下 */
function FetchOptions({ ready, onOpenSettings, onRun }: { ready: boolean; onOpenSettings(): void; onRun(kind: FetchKind, overwrite: boolean): void }) {
  const [kind, setKind] = useState<FetchKind>('profile')
  // 会替换已有内容，每次单独确认，不记住上次的选择
  const [overwrite, setOverwrite] = useState(false)
  const text = FETCH_TEXT[kind]
  return (
    <>
      <div className="mb-3 [&>div>button]:flex-1 [&>div>button]:justify-center">
        <Segmented<FetchKind> label="补全内容" value={kind} options={[{ value: 'profile', label: '补全档案' }, { value: 'avatar', label: '获取头像' }]}
          onChange={(next) => {
            setKind(next)
            setOverwrite(false)
          }} />
      </div>
      <p className="text-xs text-muted">{text.intro}支持 Serper / Tavily（优先 Serper，额度用尽自动切换 Tavily），仅发送演员名。</p>
      <p className="mt-1.5 text-xs text-muted">处理<b className="font-semibold text-fg">全库</b>已命名的人物，不受目录范围限制。</p>
      <div className="mt-3 border-t border-line pt-3">
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="mt-[3px] accent-accent" />
          <span>{text.overwrite}<span className="block text-xs text-muted">{text.hint}</span></span>
        </label>
      </div>
      {!ready && (
        <p className="mt-3 text-xs text-muted">
          请先配置 Serper 或 Tavily 任一家的 Key。
          <button type="button" onClick={onOpenSettings} className="text-accent hover:underline">去设置</button>
        </p>
      )}
      <Button variant="primary" className="mt-3 w-full" disabled={!ready} onClick={() => onRun(kind, overwrite)}>{text.run}</Button>
    </>
  )
}

function DuplicateOptions({ webReady, left, onRun, onShow, onOpenSettings }: {
  webReady: boolean
  left: number
  onRun(minSim: number, allowWeb: boolean): void
  onShow(): void
  onOpenSettings(): void
}) {
  const [minSim, setMinSim] = usePref('faceDuplicateSim', DUPLICATE_SIM)
  // 联网每次单独确认，不记住上次的选择
  const [allowWeb, setAllowWeb] = useState(false)
  return (
    <>
      <p className="mb-3 text-xs text-muted">
        在<b className="font-semibold text-fg">全库</b>已命名的人物里，找出可能是同一人的不同艺名。只列出建议，确认后才会合并。
      </p>
      <ThresholdField label="人脸相似度门槛" value={minSim} fallback={DUPLICATE_SIM} min={0.3} max={0.6}
        low="找出更多" high="把握更大" onChange={setMinSim} />
      <div className="mt-3 border-t border-line pt-3">
        <WebOption label="联网核实是否同一人不同艺名" hint="仅发送两个公开艺名，不发照片与路径"
          checked={allowWeb} ready={webReady} onChange={setAllowWeb} onOpenSettings={onOpenSettings} />
      </div>
      <Button variant="primary" className="mt-3 w-full" onClick={() => onRun(minSim, allowWeb && webReady)}>开始排查</Button>
      {left > 0 && <Button className="mt-2 w-full" onClick={onShow}>查看上次排查结果（{fmt(left)} 对）</Button>}
    </>
  )
}

function ClearButton({ disabled, onRefreshCovers, onClear }: { disabled: boolean; onRefreshCovers(): void; onClear(mode: ClearFaceMode): void }) {
  const [asking, setAsking] = useState<ClearFaceMode>()
  const all = asking === 'all'
  const row = 'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover'
  return (
    <>
      <PopButton label="清理" icon={Eraser} disabled={disabled}>
        {(close) => (
          <div className="-m-2.5">
            <button type="button" className={row} onClick={() => {
              close()
              onRefreshCovers()
            }}>
              <ImageUp size={15} strokeWidth={1.8} className="mt-0.5 shrink-0 text-muted" aria-hidden />
              <span>重评未锁定本地封面<span className="block text-xs text-muted">按最新黑条/遮眼/清晰度规则重新筛选本地封面，保留所有人工命名与已锁定头像</span></span>
            </button>
            <button type="button" className={row} onClick={() => {
              close()
              setAsking('non_female')
            }}>
              <UserRoundX size={15} strokeWidth={1.8} className="mt-0.5 shrink-0 text-muted" aria-hidden />
              <span>清理男性人脸样本…<span className="block text-xs text-muted">删除全库判定为男性的样本，性别未知的保留</span></span>
            </button>
            <button type="button" className={row} onClick={() => {
              close()
              setAsking('all')
            }}>
              <Trash2 size={15} strokeWidth={1.8} className="mt-0.5 shrink-0 text-danger" aria-hidden />
              <span><span className="text-danger">清空人脸库以便重扫…</span><span className="block text-xs text-muted">删除全部样本、人物与命名</span></span>
            </button>
          </div>
        )}
      </PopButton>
      {asking && (
        <Modal title={all ? '清空人脸库？' : '清理男性人脸样本？'} onClose={() => setAsking(undefined)}
          footer={<>
            <Button autoFocus onClick={() => setAsking(undefined)}>取消</Button>
            <Button variant="danger" className="bg-danger/10" onClick={() => {
              setAsking(undefined)
              onClear(asking)
            }}>{all ? '确认清空' : '确认清理'}</Button>
          </>}>
          {all ? <>
            <p>将清空<b className="font-semibold">全库</b>所有旧人脸样本与人工命名，合并、拆分和封面设置也会一并清除，无法撤销。</p>
            <p className="mt-2 text-muted">随后可用「仅女性 + 正脸清晰」重新扫描。媒体文件、标签以及已同步到媒体库的人物名不受影响。</p>
          </> : <>
            <p>将删除<b className="font-semibold">全库</b>判定为男性的人脸样本，不受目录范围限制，无法撤销。样本全部被删的人物会一并消失，包括已经命名的。</p>
            <p className="mt-2 text-muted">性别判断可能有误，建议先看一眼人物墙。性别未知的样本、媒体文件与媒体库里的人物名不受影响。</p>
          </>}
        </Modal>
      )}
    </>
  )
}

function ReclusterButton({ threshold, disabled, onRun }: { threshold: number; disabled: boolean; onRun(threshold: number): void }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(threshold)
  const box = useRef<HTMLDivElement>(null)
  useDismiss(open, box, setOpen)
  return (
    <div ref={box} className="relative">
      <Button icon={Waypoints} className={COMPACT} disabled={disabled} aria-expanded={open} onClick={() => {
        setValue(threshold)
        setOpen(!open)
      }}>
        重新聚类<ChevronDown size={14} className={cx(CHEVRON, 'text-faint')} aria-hidden />
      </Button>
      {open && !disabled && (
        <div role="dialog" aria-label="重新聚类" className="pop-in absolute right-0 top-10 z-40 w-80 rounded-xl bg-raised p-4 shadow-pop">
          <ThresholdField label="相似度阈值" value={value} fallback={CLUSTER_THRESHOLD} min={0.3} max={0.7}
            low="合并更多" high="区分更细" onChange={setValue} />
          <p className="mt-3 text-xs text-muted">
            对<b className="font-semibold text-fg">全库</b>未命名的人脸重新归类，不受目录范围限制。已命名的人物保持不变，只会吸收相近的人脸；拆分后没有起名的会重新归类。
          </p>
          <p className="mt-1.5 text-xs text-muted">之后扫描新人脸也使用这个阈值。</p>
          <Button variant="primary" className="mt-3 w-full" onClick={() => {
            setOpen(false)
            onRun(value)
          }}>开始重新聚类</Button>
        </div>
      )}
    </div>
  )
}
