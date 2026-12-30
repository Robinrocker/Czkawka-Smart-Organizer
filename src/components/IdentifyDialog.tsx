import { Check, Clapperboard, Hash, Lock, ScanFace, ScanSearch, Type, UserRoundCheck, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { IdentifyRun } from '../hooks/useIdentify'
import { kindOf } from '../lib/dedup'
import { choiceKey, LEVEL, levelOf, LockedError, STATUS, statusOf, type IdentityChoice } from '../lib/identify'
import { cx, errorText, fmt } from '../lib/utils'
import type { IdentifyCandidate, IdentifyItem } from '../types'
import { Thumb } from './Thumb'
import { Button, Dialog } from './ui'

interface IdentifyDialogProps {
  run: IdentifyRun
  /** 写入失败时抛出；因人工锁定被拒绝时抛出 LockedError，force 表示仍要覆盖 */
  onApply(item: IdentifyItem, choice: IdentityChoice, force?: boolean): Promise<void>
  onOpen(item: { fullPath: string }): void
  onClose(): void
}

const chip = 'inline-flex min-h-[20px] items-center gap-1 rounded-md px-1.5 text-2xs'

/** 反查结果：逐个文件核对依据，采纳后才写入数据库。 */
export function IdentifyDialog({ run, onApply, onOpen, onClose }: IdentifyDialogProps) {
  const adopted = run.items.filter((item) => item.candidates.some((_, i) => choiceKey(item, i) in run.applied)).length
  return (
    <Dialog label="反查结果" onClose={onClose} className="pop-in m-auto w-[min(920px,calc(100vw-48px))] max-w-none overflow-hidden rounded-2xl">
      <div className="flex max-h-[min(820px,calc(100vh-48px))] flex-col">
        <header className="flex items-start gap-3 border-b border-line px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">反查结果</h2>
            {/* 出错时后端的 summary 与 error 相同，只显示一次 */}
            {run.summary !== run.error && <p className="selectable mt-0.5 break-words text-xs text-muted">{run.summary}</p>}
            {run.error && <p role="alert" className="selectable mt-1 break-words text-xs text-danger">{run.error}</p>}
          </div>
          <Button variant="ghost" icon={X} aria-label="关闭" onClick={onClose} className="-mr-2 -mt-1" />
        </header>
        <div data-scroll-root className="min-h-0 flex-1 overflow-y-auto">
          {run.items.map((item, i) => (
            <IdentifyRow key={`${i}-${item.path}`} item={item} applied={run.applied} onApply={onApply} onOpen={onOpen} />
          ))}
        </div>
        <footer className="flex items-center gap-3 border-t border-line px-5 py-3">
          <p className="min-w-0 flex-1 text-xs text-muted">
            候选由本地 AI 推测或画面比对得出，请核对后再采纳。候选里空缺的字段保持原值，已有的剧情简介不会被覆盖。
          </p>
          {adopted > 0 && <span className="shrink-0 text-xs tabular-nums text-ok">已采纳 {fmt(adopted)} 个</span>}
          <Button onClick={onClose}>关闭</Button>
        </footer>
      </div>
    </Dialog>
  )
}

function IdentifyRow({ item, applied, onApply, onOpen }: { item: IdentifyItem; applied: IdentifyRun['applied'] } & Pick<IdentifyDialogProps, 'onApply' | 'onOpen'>) {
  const [saving, setSaving] = useState<IdentityChoice>()
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState<{ choice: IdentityChoice; changes: string[] }>()
  const media = useMemo(() => ({ fullPath: item.path, fileType: kindOf(item.name) }), [item.path, item.name])
  const status = statusOf(item)
  const { detectedActors, ocrCode, ocrTitle, visualSummary } = item
  // 没有内容标识就无从写入，只会出现在无法处理的文件上
  const writable = !!item.contentKey && saving === undefined
  const apply = async (choice: IdentityChoice, force = false) => {
    setSaving(choice)
    setError('')
    setBlocked(undefined)
    try {
      await onApply(item, choice, force)
    } catch (err) {
      if (err instanceof LockedError) setBlocked({ choice, changes: err.changes })
      else setError(errorText(err))
    }
    setSaving(undefined)
  }
  const adopted = item.candidates.some((_, i) => choiceKey(item, i) in applied)
  const quick = (choice: 'actor' | 'visual', label: string, title: string) => {
    const done = choiceKey(item, choice) in applied
    return (
      <Button icon={done ? Check : choice === 'actor' ? UserRoundCheck : Type} disabled={!writable || done} title={title}
        onClick={() => void apply(choice)} className="!h-7 !px-2.5 text-xs">
        {done ? '已写入' : ''}{done ? label.replace('仅写入', '') : label}
      </Button>
    )
  }
  const notes = [...new Set(Object.entries(applied).filter(([key, note]) => note && key.startsWith(`${item.contentKey}|`)).map(([, note]) => note))]

  return (
    <article aria-label={item.name} className="flex gap-4 border-b border-line px-5 py-4 last:border-b-0">
      <button type="button" title="双击打开播放" aria-label={`打开 ${item.name}`} onDoubleClick={() => onOpen(media)}
        onKeyDown={(e) => e.key === 'Enter' && onOpen(media)} className="h-fit shrink-0 overflow-hidden rounded-lg">
        <Thumb item={media} className="h-[90px] w-40" />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <h3 title={item.path} className="selectable min-w-0 flex-1 break-all font-medium">{item.name}</h3>
          <span className={cx(chip, 'shrink-0 font-medium', STATUS[status].tone)}>{STATUS[status].label}</span>
        </div>
        {(detectedActors.length > 0 || ocrCode || ocrTitle) && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {detectedActors.map((name) => (
              <span key={name} title="人脸库认出的演员" className={cx(chip, 'bg-src-auto/[0.14] text-src-auto')}><ScanFace size={11} aria-hidden />{name}</span>
            ))}
            {ocrCode && <Fact icon={<Hash size={11} aria-hidden />} label="画面番号">{ocrCode}</Fact>}
            {ocrTitle && <Fact icon={<Clapperboard size={11} aria-hidden />} label="画面片名">{ocrTitle}</Fact>}
          </div>
        )}
        {visualSummary && (
          <p className="mt-1.5 text-xs text-muted"><span className="text-faint">画面特征：</span><span className="selectable">{visualSummary}</span></p>
        )}
        {item.error && <p className="selectable mt-1.5 break-words text-xs text-danger">{item.error}</p>}
        {item.candidates.length > 0 && (
          <ul aria-label="候选作品" className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2">
            {item.candidates.slice(0, 3).map((candidate, i) => (
              <Candidate key={i} candidate={candidate} adopted={choiceKey(item, i) in applied} saving={saving === i}
                disabled={!writable} onAdopt={() => void apply(i)} />
            ))}
          </ul>
        )}
        {!item.candidates.length && status !== 'failed' && (
          <p className="mt-1.5 text-xs text-muted">
            {detectedActors.length || visualSummary ? '没有找到可信的番号，可以先写入已识别的信息。' : '没有找到番号，也没有认出演员或可用的画面特征。'}
          </p>
        )}
        {/* 候选里已包含演员，采纳后不再单独提供；画面描述是独立字段，随时可以写入 */}
        {status !== 'matched' && status !== 'failed' && ((detectedActors.length > 0 && !adopted) || visualSummary) && (
          <div className="mt-2.5 flex flex-wrap gap-2">
            {detectedActors.length > 0 && !adopted && quick('actor', '仅写入演员', '补充到人物字段，已有的人物保留')}
            {visualSummary && quick('visual', '仅写入画面描述', '只写入画面描述，剧情简介不变')}
          </div>
        )}
        {notes.map((note) => <p key={note} role="status" className="mt-2 text-xs text-muted">{note}</p>)}
        {error && <p role="alert" className="mt-2 break-words text-xs text-danger">写入失败：{error}</p>}
        {blocked && (
          <div role="alert" className="mt-2.5 rounded-lg bg-src-plot/[0.12] px-3 py-2.5 text-xs">
            <p className="flex items-center gap-1.5 font-medium text-src-plot"><Lock size={12} className="shrink-0" aria-hidden />这个文件已人工锁定，本次没有写入</p>
            <p className="mt-1 text-muted">{blocked.changes.length ? '强制覆盖会替换你确认过的内容：' : '强制覆盖会替换你确认过的演员、剧情或画面描述。'}</p>
            {blocked.changes.map((text) => <p key={text} className="selectable mt-0.5 line-clamp-3 break-words">{text}</p>)}
            <div className="mt-2 flex gap-2">
              <Button onClick={() => setBlocked(undefined)} className="!h-7 !px-2.5 text-xs">保留原内容</Button>
              <Button variant="danger" disabled={!writable} onClick={() => void apply(blocked.choice, true)} className="!h-7 bg-danger/10 !px-2.5 text-xs">强制覆盖已锁定项</Button>
            </div>
          </div>
        )}
      </div>
    </article>
  )
}

const Fact = ({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) => (
  <span className={cx(chip, 'border border-line text-muted')}>{icon}{label}<span className="selectable text-fg">{children}</span></span>
)

function Candidate({ candidate, adopted, saving, disabled, onAdopt }: {
  candidate: IdentifyCandidate
  adopted: boolean
  saving: boolean
  disabled: boolean
  onAdopt(): void
}) {
  const { code, title, actor, confidence, reason, plotHint, source } = candidate
  const level = LEVEL[levelOf(confidence)]
  return (
    <li className={cx('flex flex-col rounded-xl border p-3', adopted ? 'border-ok/50 bg-ok/[0.06]' : 'border-line bg-canvas/60')}>
      <div className="flex items-center justify-between gap-2">
        <span className="selectable min-w-0 break-all font-mono text-sm font-semibold text-accent">{code || '番号未知'}</span>
        <span className={cx(chip, 'shrink-0 font-medium', level.tone)}>{level.label}</span>
      </div>
      {source === 'avscan' && (
        <span title="抽取多帧画面到 AVScan 比对得出" className={cx(chip, 'mt-1 w-fit bg-src-auto/[0.14] font-medium text-src-auto')}><ScanSearch size={11} aria-hidden />AVScan 帧匹配</span>
      )}
      <p className={cx('mt-1 break-words', title ? 'selectable font-medium' : 'text-xs text-faint')}>{title || '片名未知'}</p>
      <p className="mt-0.5 break-words text-xs text-muted">{actor ? <>演员：<span className="selectable">{actor}</span></> : '演员未知'}</p>
      {reason && <p className="mt-1.5 break-words text-xs text-muted"><span className="text-faint">依据：</span>{reason}</p>}
      {plotHint && <p title={plotHint} className="mt-1.5 line-clamp-4 text-xs text-muted"><span className="text-faint">剧情提示：</span>{plotHint}</p>}
      <div className="mt-auto pt-3">
        <Button variant={adopted ? 'soft' : 'primary'} icon={adopted ? Check : undefined} disabled={disabled || adopted} onClick={onAdopt}
          className={cx('!h-7 w-full text-xs', adopted && '!text-ok !opacity-100')}>
          {adopted ? '已采纳' : saving ? '正在写入…' : '采纳并写入'}
        </Button>
      </div>
    </li>
  )
}
