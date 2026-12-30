import { CircleCheck, Copy, Eye, FolderInput, FolderOpen, FolderSearch, Funnel, TriangleAlert, X } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { ContextMenu, type MenuEntry } from '../components/ContextMenu'
import { IntakeChat } from '../components/IntakeChat'
import { IntakeAskDialog, IntakeExecDialog, IntakeResultDialog, IntakeRulesDialog } from '../components/IntakeDialogs'
import { IntakeFilterBar } from '../components/IntakeFilterBar'
import { IntakePlanList } from '../components/IntakePlanList'
import { IntakeToolbar } from '../components/IntakeToolbar'
import { fileMenu } from '../components/MediaGrid'
import { QuickLookModal } from '../components/QuickLookModal'
import { ReassignDialog } from '../components/ReassignDialog'
import { useToast } from '../components/Toast'
import { Button, EmptyState } from '../components/ui'
import type { AiTaskState } from '../hooks/useAiTask'
import { useEscape } from '../hooks/useEscape'
import { useFileActions } from '../hooks/useFileActions'
import { useIntake } from '../hooks/useIntake'
import { useMedia } from '../hooks/useMedia'
import { usePref } from '../hooks/usePref'
import { useRowKeys } from '../hooks/useRowKeys'
import type { SearchApiState } from '../hooks/useSearchApi'
import { useSpaceKey } from '../hooks/useSpaceKey'
import { filterPlans, groupPlans, isManual, pathKey, planKind, planMedia, summarize, type IntakeFilter, type IntakeView } from '../lib/intake'
import { api } from '../lib/ipc'
import { cx, fmt, fmtSize } from '../lib/utils'
import type { IntakeExecResult, IntakeMode, IntakePlanItem, MediaItem } from '../types'

interface IntakePageProps {
  ai: AiTaskState
  searchApi: SearchApiState
  onOpenSettings(): void
  /** 移入改动了文件位置，媒体库与人物页需要刷新 */
  onLibraryChange(): void
  onOpenLibrary(): void
}

type DialogState =
  | { kind: 'execute' | 'rules' | 'reset' | 'replan' }
  | { kind: 'reassign'; ids: number[] }
  | { kind: 'result'; result: IntakeExecResult & { cancelled: boolean } }

export function IntakePage({ ai, searchApi, onOpenSettings, onLibraryChange, onOpenLibrary }: IntakePageProps) {
  const notify = useToast()
  const fileActions = useFileActions()
  const { attempt, openItem, revealItem } = fileActions
  const intake = useIntake(ai)
  const { state, busy, select } = intake

  // 只记录用户改过的设置，没改过的跟随会话
  const [picks, setPicks] = useState<{ source?: string; target?: string; mode?: IntakeMode; faceLink?: boolean }>({})
  const source = picks.source ?? state?.sourceRoot ?? ''
  const target = picks.target ?? state?.targetRoot ?? ''
  const mode = picks.mode ?? state?.mode ?? 'files'
  const faceLink = picks.faceLink ?? (state?.hasSession ? state.useFaceLink : true)
  const [allowWeb, setAllowWeb] = usePref('intakeAllowWeb', false)

  const [layout, setLayout] = usePref<IntakeView>('intakeView', 'group')
  const [filter, setFilter] = useState<IntakeFilter>('all')
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  /** 点选的行，用于批量改派；与决定是否移入的勾选无关 */
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  /** 高亮行：空格预览、回车打开的对象 */
  const [cursor, setCursor] = useState<number>()
  const [look, setLook] = useState<MediaItem>()
  const [menu, setMenu] = useState<{ x: number; y: number; plan: IntakePlanItem }>()
  const [dialog, setDialog] = useState<DialogState>()
  const clearPicked = () => {
    setPicked(new Set())
    setCursor(undefined)
  }

  // 窄屏时军师是盖在右侧的抽屉，默认收起；宽屏并排显示
  const narrow = useMedia('(max-width: 1179px)')
  const [docked, setDocked] = usePref('intakeChat', true)
  const [drawer, setDrawer] = useState(false)
  const chatOpen = narrow ? drawer : docked
  const setChatOpen = narrow ? setDrawer : setDocked

  const page = useRef<HTMLDivElement>(null)
  useEscape(page, () => {
    if (picked.size || cursor !== undefined) clearPicked()
    else if (narrow) setDrawer(false)
  })

  const plans = state?.plans
  const view = useMemo(() => filterPlans(plans ?? [], filter, query), [plans, filter, query])
  const groups = useMemo(() => (layout === 'group' ? groupPlans(view) : undefined), [layout, view])
  const chosen = useMemo(() => summarize((plans ?? []).filter((p) => p.selected)), [plans])
  const active = view.filter((p) => picked.has(p.id))

  const onPick = useCallback((ids: number[], add: boolean) => setPicked((old) => {
    const next = new Set(old)
    for (const id of ids) {
      if (add) next.add(id)
      else next.delete(id)
    }
    return next
  }), [])
  const onReassign = useCallback((ids: number[]) => setDialog({ kind: 'reassign', ids }), [])
  const onCollapse = useCallback((key: string) => setCollapsed((old) => {
    const next = new Set(old)
    if (!next.delete(key)) next.add(key)
    return next
  }), [])

  // ---- 预览、打开与定位：顺序与屏幕上一致，折叠的分组不算
  const section = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => (groups ? groups.flatMap((g) => (collapsed.has(g.key) ? [] : g.plans)) : view), [groups, view, collapsed])
  const media = useMemo(() => rows.map(planMedia).filter((item) => item.fileType !== 'other'), [rows])
  const current = rows.find((p) => p.id === cursor)
  /** 切换高亮行；只选中一项时选中跟着走，多选是留给批量改派的，不动它 */
  const moveTo = (id: number) => {
    setCursor(id)
    if (picked.size <= 1) setPicked(new Set([id]))
  }
  const onReveal = useCallback((plan: IntakePlanItem) => revealItem({ fullPath: plan.sourcePath }), [revealItem])
  // 后端只允许打开图片与视频；文件夹与文档改为定位
  const openPlan = (plan: IntakePlanItem) => (planKind(plan) === 'other' ? onReveal(plan) : openItem({ fullPath: plan.sourcePath }))
  const onLook = useCallback((plan: IntakePlanItem) => {
    setCursor(plan.id)
    if (planKind(plan) !== 'other') setLook(planMedia(plan))
    else notify('info', `${plan.isDir ? '文件夹' : '这种文件'}没有预览，按 Enter 在资源管理器中${plan.isDir ? '打开' : '定位'}`)
  }, [notify])
  const onMenu = useCallback((plan: IntakePlanItem, x: number, y: number) => {
    setCursor(plan.id)
    setMenu({ plan, x, y })
  }, [])
  const closeMenu = useCallback(() => setMenu(undefined), [])
  const menuEntries = (plan: IntakePlanItem): MenuEntry[] => {
    const item = { fullPath: plan.sourcePath }
    const kind = planKind(plan)
    if (kind !== 'other') {
      return [{ label: '快速预览 (Space)', icon: Eye, run: () => onLook(plan) }, ...fileMenu(item, fileActions, kind === 'video' ? '打开播放' : '打开查看')]
    }
    return [
      { label: plan.isDir ? '在资源管理器中打开' : '在资源管理器中定位', icon: FolderOpen, run: () => onReveal(plan) },
      { label: '复制完整路径', icon: Copy, run: () => void fileActions.copyPath(item) },
    ]
  }
  useSpaceKey(section, current && (() => onLook(current)))
  useRowKeys(section, list, {
    onMove: (step) => {
      if (!rows.length) return
      const at = current ? rows.indexOf(current) : -1
      moveTo(rows[at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + step))].id)
    },
    onEnter: current && (() => openPlan(current)),
  })
  const allCollapsed = !!groups?.length && groups.every((g) => collapsed.has(g.key))

  if (!state) {
    return intake.loadError ? (
      <EmptyState icon={TriangleAlert} title="读取入库会话失败" text={intake.loadError}>
        <Button variant="primary" onClick={() => void intake.reload()}>重试</Button>
      </EmptyState>
    ) : ai.running ? (
      <EmptyState icon={FolderInput} title="等待其他任务完成" text="入库会话要等当前的 AI 任务结束后才能读取，完成后会自动打开。" />
    ) : (
      <EmptyState icon={FolderInput} title="正在读取入库会话" text="会恢复上次的方案与对话记录。" />
    )
  }

  const pickFolder = (which: 'source' | 'target') => attempt('选择文件夹', async () => {
    const folder = await api.pickFolder()
    if (folder) setPicks((old) => ({ ...old, [which]: folder }))
  })

  const generate = async () => {
    setDialog(undefined)
    const ok = await intake.plan({ sourceRoot: source, targetRoot: target, mode, useFaceLink: faceLink, allowWeb: allowWeb && searchApi.ready })
    if (!ok) return
    setPicks({})
    clearPicked()
    setCollapsed(new Set())
    setFilter('all')
    setQuery('')
  }
  // 重新生成会替换整份计划并清空对话，有人工指定或对话记录时先问一声
  const manual = state.plans.filter(isManual).length
  const start = () => (manual || state.chatHistory.length ? setDialog({ kind: 'replan' }) : void generate())

  const execute = async (leaveLnk: boolean, ids: number[]) => {
    setDialog(undefined)
    const result = await intake.execute(leaveLnk, ids)
    // 没有结果时是中途出错，可能已经移走了一部分
    if (!result || result.moved) onLibraryChange()
    if (!result) return
    clearPicked()
    setDialog({ kind: 'result', result })
  }

  const running = ai.running?.kind
  const rootsChanged = pathKey(source) !== pathKey(state.sourceRoot) || pathKey(target) !== pathKey(state.targetRoot)
  // 与后端一致：目录和分拣方式都没变时，人工指定会带到新方案
  const keepsManual = !rootsChanged && mode === state.mode
  const changed = state.hasSession && [
    rootsChanged && '目录',
    mode !== state.mode && '分拣方式',
    faceLink !== state.useFaceLink && '人脸联动',
  ].filter(Boolean).join('、')
  const reassigning = dialog?.kind === 'reassign' ? state.plans.filter((p) => dialog.ids.includes(p.id)) : []

  return (
    <div ref={page} className="flex h-full flex-col">
      <IntakeToolbar ai={ai} source={source} target={target} mode={mode} faceLink={faceLink} hasSession={state.hasSession}
        selected={chosen.items} busy={busy} onPick={(which) => void pickFolder(which)}
        onMode={(next) => setPicks((old) => ({ ...old, mode: next }))} onFaceLink={(next) => setPicks((old) => ({ ...old, faceLink: next }))}
        onPlan={start} onExecute={() => setDialog({ kind: 'execute' })} onReset={() => setDialog({ kind: 'reset' })}
        onCancel={() => void attempt('取消任务', ai.cancel)} />

      {changed && (
        <div role="status" className="flex shrink-0 items-center gap-2.5 border-b border-line bg-src-plot/[0.1] px-4 py-1.5 text-xs">
          <TriangleAlert size={14} className="shrink-0 text-src-plot" aria-hidden />
          <p className="min-w-0 flex-1">{changed}已更改，下面仍是上一次生成的方案，执行时也以它为准。</p>
          <Button className="!h-7 text-xs" disabled={busy} onClick={() => setPicks({})}>还原设置</Button>
        </div>
      )}

      {!state.plans.length ? (
        <div className="min-h-0 flex-1">
          {running === 'intake_plan' ? (
            <EmptyState icon={FolderSearch} title="正在分析待入库内容" text="只读取，不移动任何文件。你可以先去别的页面，完成后方案会留在这里。" />
          ) : state.hasSession ? (
            <EmptyState icon={CircleCheck} title="没有待入库的条目" text="源目录里的内容都已处理，或没有可以分拣的文件。更换目录后可以重新生成方案。" />
          ) : (
            <EmptyState icon={FolderInput} title="给新文件找到合适的位置"
              text={source && target ? '先读取分类库的目录与命名习惯，再为每个文件推荐去向。生成方案不会移动任何文件，确认之后才执行。' : '先在上方选择待入库的源目录和目标分类库，再生成方案。生成方案不会移动任何文件。'}>
              {source && target && <Button variant="primary" disabled={busy} onClick={start}>生成入库方案</Button>}
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <section ref={section} aria-label="入库分拣计划" className="flex min-w-0 flex-1 flex-col">
            <IntakeFilterBar state={state} view={view} filter={filter} query={query} layout={layout} allCollapsed={allCollapsed}
              chatOpen={chatOpen} chatAlert={!chatOpen && state.hasPending} locked={busy} onFilter={setFilter} onQuery={setQuery} onLayout={setLayout}
              onCollapseAll={() => setCollapsed(new Set(allCollapsed ? [] : groups?.map((g) => g.key)))} onSelect={select}
              onRules={() => setDialog({ kind: 'rules' })} onToggleChat={() => setChatOpen(!chatOpen)} />
            <div className="relative min-h-0 flex-1">
              {view.length ? (
                // 换筛选或视图后从顶部看起
                <IntakePlanList key={`${layout}:${filter}`} listRef={list} groups={groups} plans={view} collapsed={collapsed} picked={picked} cursor={cursor} locked={busy}
                  onCollapse={onCollapse} onPick={onPick} onCursor={setCursor} onLook={onLook} onReveal={onReveal} onMenu={onMenu} onSelect={select} onReassign={onReassign} />
              ) : (
                <EmptyState icon={Funnel} title="没有符合条件的条目" text="换一个筛选条件，或清空搜索。">
                  <Button onClick={() => {
                    setFilter('all')
                    setQuery('')
                  }}>查看全部条目</Button>
                </EmptyState>
              )}
              {active.length > 0 && (
                <div role="toolbar" aria-label="批量改派" className="pop-in absolute bottom-3 left-1/2 z-10 flex w-max -translate-x-1/2 items-center gap-0.5 rounded-xl bg-raised p-1 shadow-pop">
                  <span className="px-2.5 text-xs tabular-nums text-muted">已选中 <b className="font-semibold text-fg">{fmt(active.length)}</b> 项</span>
                  <Button variant="ghost" icon={FolderInput} disabled={busy} onClick={() => onReassign(active.map((p) => p.id))} className="!px-2 text-xs">批量改派</Button>
                  <Button variant="ghost" icon={X} aria-label="取消选中" title="取消选中（Esc）" onClick={clearPicked} />
                </div>
              )}
            </div>
            <p className="flex shrink-0 gap-4 overflow-hidden whitespace-nowrap border-t border-line px-4 py-2 text-xs tabular-nums text-muted">
              <span>共 {fmt(state.plans.length)} 项，已勾选 {fmt(chosen.items)} 项{chosen.items > 0 && `，${fmtSize(chosen.bytes)}`}</span>
              {state.faceLinkedCount > 0 && <span>人脸命中 {fmt(state.faceLinkedCount)} 项</span>}
              <span className="ml-auto truncate text-faint">空格预览，Enter 打开；点击条目可多选改派，Shift 连选</span>
            </p>
          </section>
          {/* 收起时仍保持挂载，不丢输入框里的草稿 */}
          <aside aria-label="AI 军师" hidden={!chatOpen} className={cx('flex-col', chatOpen && 'flex',
            narrow ? 'slide-in absolute inset-y-0 right-0 z-20 w-[400px] max-w-[92%] bg-panel shadow-pop' : 'w-[36%] min-w-[340px] max-w-[580px] shrink-0 border-l border-line')}>
            <IntakeChat open={chatOpen} intake={intake} state={state} thinking={running === 'intake_chat' ? ai.running?.message : undefined} webReady={searchApi.ready}
              allowWeb={allowWeb} onAllowWeb={setAllowWeb} onOpenSettings={onOpenSettings} onClose={() => setChatOpen(false)} />
          </aside>
        </div>
      )}

      {dialog?.kind === 'execute' && <IntakeExecDialog state={state} onClose={() => setDialog(undefined)} onConfirm={(lnk, ids) => void execute(lnk, ids)} />}
      {dialog?.kind === 'result' && (
        <IntakeResultDialog result={dialog.result} onClose={() => setDialog(undefined)} onOpenLibrary={() => {
          setDialog(undefined)
          onOpenLibrary()
        }} />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menuEntries(menu.plan)} onClose={closeMenu} />}
      {look && (
        <QuickLookModal items={media} total={media.length} item={look} returnFocus={list} onOpen={openItem} onReveal={revealItem}
          onChange={(next) => {
            setLook(next)
            moveTo(rows.find((p) => planMedia(p).contentKey === next.contentKey)!.id)
          }} onClose={() => setLook(undefined)} />
      )}
      {dialog?.kind === 'rules' && (
        <IntakeRulesDialog rules={state.rules} locked={busy} onRemove={(id) => void intake.removeRule(id)} onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === 'reassign' && reassigning.length > 0 && (
        <ReassignDialog state={state} plans={reassigning} busy={busy} onClose={() => setDialog(undefined)} onSubmit={async (req) => {
          if (!(await intake.reassign(req))) return
          setDialog(undefined)
          setPicked(new Set())
        }} />
      )}
      {dialog?.kind === 'replan' && (
        <IntakeAskDialog title="重新生成方案？" action="重新生成" onClose={() => setDialog(undefined)} onConfirm={() => void generate()}
          text={['会按当前设置重新分析，替换现有计划，并清空军师对话与待确认方案。',
            manual > 0 && (keepsManual ? `你手动指定的 ${fmt(manual)} 项会保留。` : `目录或分拣方式已更改，你手动指定的 ${fmt(manual)} 项不会带到新方案。`),
            '不会移动任何文件。'].filter(Boolean).join('')} />
      )}
      {dialog?.kind === 'reset' && (
        <IntakeAskDialog title="重置入库会话？" action="重置会话" onClose={() => setDialog(undefined)} onConfirm={async () => {
          setDialog(undefined)
          // 目录选择留着，方便直接重新开始
          setPicks({ source, target, mode, faceLink })
          if (await intake.reset()) clearPicked()
        }} text="会清空当前方案、改派与对话记录，不影响任何文件。" />
      )}
    </div>
  )
}
