import { Merge, UsersRound, X } from 'lucide-react'
import type { DuplicateRun, MergeProgress } from '../hooks/useDuplicates'
import { badgesOf, type DuplicateItem } from '../lib/duplicates'
import { personLabel } from '../lib/faces'
import { cx, fmt } from '../lib/utils'
import type { DuplicatePersonSummary, FacePerson } from '../types'
import { FaceThumb } from './Thumb'
import { Button, Dialog, EmptyState } from './ui'

interface DuplicatePersonsDialogProps {
  run: DuplicateRun
  /** 全库人物，用来取头像 */
  people: ReadonlyMap<number, FacePerson>
  /** 正在合并；期间不能改选或关闭 */
  progress?: MergeProgress
  onEdit(change: (item: DuplicateItem) => DuplicateItem): void
  onMerge(keys: string[]): void
  onClose(): void
}

/** 同人合并建议：逐对核对头像与依据，选好保留的主名后再合并。 */
export function DuplicatePersonsDialog({ run, people, progress, onEdit, onMerge, onClose }: DuplicatePersonsDialogProps) {
  const { items, summary, merged } = run
  const picked = items.filter((item) => item.picked)
  const all = items.length > 0 && picked.length === items.length
  const busy = !!progress
  const close = () => !busy && onClose()
  return (
    <Dialog label="同人合并建议" onClose={close} className="pop-in m-auto w-[min(880px,calc(100vw-48px))] max-w-none overflow-hidden rounded-2xl">
      <div className="flex max-h-[min(820px,calc(100vh-48px))] flex-col">
        <header className="flex items-start gap-3 border-b border-line px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">同人合并建议<span className="ml-2 font-normal tabular-nums text-muted">{fmt(items.length)} 对候选</span></h2>
            <p className="selectable mt-0.5 break-words text-xs text-muted">{summary}</p>
          </div>
          <Button variant="ghost" icon={X} aria-label="关闭" disabled={busy} onClick={close} className="-mr-2 -mt-1" />
        </header>
        {items.length > 0 ? <>
          <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line px-5 text-xs">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={all} disabled={busy} className="accent-accent"
                ref={(el) => {
                  if (el) el.indeterminate = picked.length > 0 && !all
                }}
                onChange={() => onEdit((item) => ({ ...item, picked: !all }))} />
              {all ? '取消全选' : '全选'}
            </label>
            <span className="tabular-nums text-muted">已勾选 {fmt(picked.length)} 对</span>
            <span className="ml-auto text-faint">高置信的已默认勾选。单击头像选择保留哪个名字</span>
          </div>
          <ul data-scroll-root aria-label="候选" className="min-h-0 flex-1 overflow-y-auto">
            {items.map((item) => (
              <PairRow key={item.key} item={item} people={people} busy={busy} merging={progress?.key === item.key} onMerge={() => onMerge([item.key])}
                onChange={(part) => onEdit((old) => (old.key === item.key ? { ...old, ...part } : old))} />
            ))}
          </ul>
        </> : (
          <div className="h-60">
            <EmptyState icon={UsersRound} title="候选都已处理" text={merged ? `本次共合并 ${fmt(merged)} 对同人。` : '相关人物已在别处合并或清理。'} />
          </div>
        )}
        <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p className="min-w-0 flex-1 text-xs text-muted">
            合并后保留主名，另一个名字记为曾用艺名。合并不能一键撤销，请先核对头像。
            {merged > 0 && <span className="ml-2 tabular-nums text-ok">已合并 {fmt(merged)} 对</span>}
          </p>
          <Button disabled={busy} onClick={close}>关闭</Button>
          {items.length > 0 && (
            <Button variant="primary" icon={Merge} disabled={busy || !picked.length} onClick={() => onMerge(picked.map((item) => item.key))}>
              {progress && progress.total > 1 ? `正在合并 ${progress.at}/${progress.total}…` : `一键合并已勾选 (${fmt(picked.length)} 对)`}
            </Button>
          )}
        </footer>
      </div>
    </Dialog>
  )
}

function PairRow({ item, people, busy, merging, onChange, onMerge }: {
  item: DuplicateItem
  people: ReadonlyMap<number, FacePerson>
  busy: boolean
  merging: boolean
  onChange(part: Partial<DuplicateItem>): void
  onMerge(): void
}) {
  const { pair, targetId, picked, note, error } = item
  const { personA, personB, faceSim, webEvidence, reason } = pair
  const title = `${personLabel(personA)} 与 ${personLabel(personB)}`
  const side = (person: DuplicatePersonSummary) => (
    <PersonSide person={person} cover={people.get(person.personId)} kept={person.personId === targetId} disabled={busy}
      onKeep={() => onChange({ targetId: person.personId })} />
  )
  return (
    <li aria-label={title} className={cx('border-b border-line px-5 py-3 last:border-b-0', picked && 'bg-accent/[0.05]')}>
      <div className="flex items-center gap-3">
        <input type="checkbox" aria-label={`勾选 ${title}`} checked={picked} disabled={busy} onChange={(e) => onChange({ picked: e.target.checked })}
          className="shrink-0 accent-accent" />
        <div role="radiogroup" aria-label="保留为主名" className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,1fr)] items-center gap-3">
          {side(personA)}
          <div className="min-w-0 text-center">
            {/* 引擎在两边没有可比对的人脸时返回 0 */}
            <p className={cx('font-semibold tabular-nums', faceSim > 0 ? 'text-xl' : 'text-sm text-muted')}>{faceSim > 0 ? `${Math.round(faceSim * 100)}%` : '无法比对'}</p>
            <p className="text-2xs text-faint">人脸相似度</p>
            <div className="mt-1.5 flex flex-wrap justify-center gap-1">
              {badgesOf(pair).map(({ label, tone }) => (
                <span key={label} className={cx('inline-flex min-h-[20px] items-center rounded-md px-1.5 text-2xs font-medium', tone)}>{label}</span>
              ))}
            </div>
            {reason && <p title={reason} className="mt-1.5 line-clamp-2 break-words text-xs text-muted">{reason}</p>}
            {webEvidence && <p title={webEvidence} className="mt-0.5 line-clamp-3 break-words text-xs text-muted"><span className="text-faint">联网核实：</span>{webEvidence}</p>}
          </div>
          {side(personB)}
        </div>
        <Button disabled={busy} onClick={onMerge} className="w-[84px]">{merging ? '合并中…' : '立即合并'}</Button>
      </div>
      {note && <p className="mt-1.5 text-center text-xs text-src-plot">{note}</p>}
      {error && <p role="alert" className="selectable mt-1.5 break-words text-center text-xs text-danger">合并失败：{error}</p>}
    </li>
  )
}

function PersonSide({ person, cover, kept, disabled, onKeep }: {
  person: DuplicatePersonSummary
  cover?: FacePerson
  kept: boolean
  disabled: boolean
  onKeep(): void
}) {
  const label = personLabel(person)
  return (
    <button type="button" role="radio" aria-checked={kept} aria-label={`保留「${label}」为主名`} disabled={disabled} onClick={onKeep}
      className={cx('flex min-w-0 flex-col items-center rounded-xl border px-2 pb-2 pt-3 transition-colors', kept ? 'border-accent/60 bg-accent/[0.1]' : 'border-line hover:bg-hover')}>
      <span className="relative">
        <FaceThumb path={cover?.coverThumbPath ?? ''} retry={cover} className={cx('h-[72px] w-[72px] rounded-full shadow-card', kept && 'ring-2 ring-accent')} />
        {kept && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-accent px-2 text-2xs font-medium text-on-accent">主名</span>}
      </span>
      <span title={label} className="mt-2 line-clamp-2 max-w-full break-words font-medium">{label}</span>
      <span className="mt-0.5 text-2xs tabular-nums text-faint">{fmt(person.mediaCount)} 部作品 · {fmt(person.faceCount)} 张人脸</span>
      <span className={cx('mt-0.5 text-2xs', kept ? 'text-accent' : 'text-muted')}>{kept ? '合并后保留' : '点击设为主名'}</span>
    </button>
  )
}
