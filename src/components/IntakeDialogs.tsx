import { CircleCheck, Clapperboard, Copy, FolderInput, FolderPlus, ScrollText, Trash2, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { useFileActions } from '../hooks/useFileActions'
import { usePref } from '../hooks/usePref'
import { isCrossDrive, isManual, needsReview, summarize } from '../lib/intake'
import { fmt, fmtSize } from '../lib/utils'
import type { IntakeExecResult, IntakeRuleItem, IntakeState } from '../types'
import { Button, Modal } from './ui'

/** 执行前的确认：移动多少、新建哪些目录、是否留下快捷方式。 */
export function IntakeExecDialog({ state, onClose, onConfirm }: {
  state: IntakeState
  onClose(): void
  onConfirm(leaveLnk: boolean, ids: number[]): void
}) {
  // 以打开弹窗时的勾选为准，确认的就是看到的这些
  const [chosen] = useState(() => state.plans.filter((p) => p.selected))
  const [leaveLnk, setLeaveLnk] = usePref('intakeLeaveLnk', false)
  const sum = summarize(chosen)
  const cross = isCrossDrive(state.sourceRoot, state.targetRoot)
  const review = chosen.filter((p) => needsReview(p) && !isManual(p)).length
  const medium = chosen.filter((p) => p.confidence === 'medium').length
  const warnings = [
    review && `${fmt(review)} 项仍是低置信或待复核，请确认已经看过去向。`,
    medium && `${fmt(medium)} 项是中置信，建议核对后再移入。`,
  ].filter((text) => typeof text === 'string')
  return (
    <Modal wide title="确认执行安全移入" onClose={onClose}
      footer={<>
        <Button onClick={onClose}>再检查一下</Button>
        <Button variant="ok" icon={FolderInput} onClick={() => onConfirm(leaveLnk, chosen.map((p) => p.id))}>确认移入 {fmt(sum.items)} 项</Button>
      </>}>
      <p>
        将把 <b className="font-semibold">{fmt(sum.items)} 项</b>（{fmt(sum.files)} 个文件，共 {fmtSize(sum.bytes)}）移到 <b className="font-semibold">{fmt(sum.targets)} 个目录</b>。
      </p>
      <dl className="mt-3 grid grid-cols-[64px_1fr] gap-x-3 gap-y-1 rounded-xl border border-line bg-hover px-3.5 py-2.5 text-xs">
        <dt className="text-muted">源目录</dt><dd className="break-all">{state.sourceRoot}</dd>
        <dt className="text-muted">分类库</dt><dd className="break-all">{state.targetRoot}</dd>
      </dl>
      <h3 className="mt-3.5 flex items-center gap-1.5 font-medium">
        <FolderPlus size={15} className="text-ok" aria-hidden />{sum.created.length ? `将新建 ${fmt(sum.created.length)} 个目录` : '不需要新建目录'}
      </h3>
      {sum.created.length > 0 && (
        <ul aria-label="将新建的目录" className="mt-1.5 max-h-32 divide-y divide-line overflow-y-auto rounded-xl border border-line px-3.5">
          {sum.created.map(([rel, count]) => (
            <li key={rel} className="flex items-center gap-3 py-1.5 text-xs">
              <span className="min-w-0 flex-1 break-all">{rel}</span>
              <span className="shrink-0 tabular-nums text-muted">{fmt(count)} 项</span>
            </li>
          ))}
        </ul>
      )}
      <label className="mt-3.5 flex items-start gap-2">
        <input type="checkbox" checked={leaveLnk} onChange={(e) => setLeaveLnk(e.target.checked)} className="mt-[3px] accent-accent" />
        <span>
          在原位置留下快捷方式 (.lnk)
          <span className="block text-xs text-muted">
            {cross ? '源目录与分类库不在同一磁盘：移动需要复制数据，会比较慢；目标盘断开后，快捷方式会打不开。' : '从原来的位置双击，会打开移入后的文件。'}
          </span>
        </span>
      </label>
      {warnings.length > 0 && (
        <ul className="mt-3 list-disc space-y-0.5 pl-4 text-xs text-src-plot">{warnings.map((text) => <li key={text}>{text}</li>)}</ul>
      )}
      <p className="mt-3 text-xs text-muted">执行期间请不要改动这些文件。每一步都会写入流水记录。</p>
    </Modal>
  )
}

/** 移动文件后的结果，逐条列出失败原因。 */
export function IntakeResultDialog({ result, onOpenLibrary, onClose }: {
  result: IntakeExecResult & { cancelled: boolean }
  onOpenLibrary(): void
  onClose(): void
}) {
  const { copyPath } = useFileActions()
  const { moved, failed, skipped, createdDirs = [], errors = [], logPath } = result
  // 主文件都已移入，但附属文件或快捷方式可能出了问题
  const complete = !failed && !skipped
  const clean = complete && !errors.length && result.ok
  const Icon = clean ? CircleCheck : TriangleAlert
  const title = complete ? (clean ? '入库完成' : '入库完成，有些问题需要留意') : result.cancelled ? '已停止移入' : '入库没有全部完成'
  return (
    <Modal wide title={title} onClose={onClose}
      footer={<>
        {logPath && <Button icon={Copy} onClick={() => void copyPath({ fullPath: logPath })}>复制流水路径</Button>}
        {moved > 0 && <Button icon={Clapperboard} onClick={onOpenLibrary}>去媒体库查看</Button>}
        <Button variant="primary" onClick={onClose}>知道了</Button>
      </>}>
      <p className="flex items-center gap-2">
        <Icon size={17} className={clean ? 'shrink-0 text-ok' : 'shrink-0 text-src-plot'} aria-hidden />
        <span className="tabular-nums">已移入 <b className="font-semibold">{fmt(moved)}</b> 项，失败 {fmt(failed)} 项，跳过 {fmt(skipped)} 项。</span>
      </p>
      {result.summary && <p className="selectable mt-1.5 break-words pl-[25px] text-xs text-muted">{result.summary}</p>}
      {createdDirs.length > 0 && <p className="mt-3 break-words text-xs text-muted">新建目录：{createdDirs.join('、')}</p>}
      {errors.length > 0 && (
        <ul aria-label="问题明细" className="mt-3 max-h-52 divide-y divide-line overflow-y-auto rounded-xl border border-line px-3.5">
          {errors.map(({ source, error }, i) => (
            <li key={i} className="selectable py-2 text-xs"><p className="break-all">{source}</p><p className="mt-0.5 text-danger">{error}</p></li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

export function IntakeRulesDialog({ rules, locked, onRemove, onClose }: {
  rules: IntakeRuleItem[]
  locked: boolean
  onRemove(id: string): void
  onClose(): void
}) {
  return (
    <Modal wide title="已保存的分拣规则" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>完成</Button>}>
      <p className="text-xs text-muted">应用军师的方案后，对应的规则会列在这里。</p>
      {rules.length ? (
        <ul className="mt-3 max-h-80 divide-y divide-line overflow-y-auto rounded-xl border border-line">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-center gap-3 py-2.5 pl-3.5 pr-2">
              <div className="min-w-0 flex-1">
                <p className="selectable break-words">{rule.description}</p>
                <p className="mt-0.5 text-xs text-muted">{[rule.ruleType, rule.targetRel && `归入 ${rule.targetRel}`].filter(Boolean).join(' · ')}</p>
              </div>
              <Button variant="danger" icon={Trash2} disabled={locked} aria-label={`删除规则：${rule.description}`} title="删除这条规则" onClick={() => onRemove(rule.id)} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 flex flex-col items-center gap-2 rounded-xl border border-line py-8 text-muted">
          <ScrollText size={22} strokeWidth={1.5} className="text-faint" aria-hidden />还没有保存的规则
        </p>
      )}
    </Modal>
  )
}

export function IntakeAskDialog({ title, text, action, onClose, onConfirm }: {
  title: string
  text: string
  action: string
  onClose(): void
  onConfirm(): void
}) {
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <Button autoFocus onClick={onClose}>取消</Button>
      <Button variant="danger" onClick={onConfirm} className="bg-danger/10">{action}</Button>
    </>}>
      <p className="text-muted">{text}</p>
    </Modal>
  )
}
