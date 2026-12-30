import { Merge, X } from 'lucide-react'
import { personLabel } from '../lib/faces'
import { cx, fmt } from '../lib/utils'
import type { FacePerson } from '../types'
import { FaceThumb } from './Thumb'
import { Button } from './ui'

interface MergeBarProps {
  picked: FacePerson[]
  target: FacePerson
  merging: boolean
  onTarget(personId: number): void
  onMerge(): void
  onClear(): void
}

/** 人物墙顶部的合并浮条：单击头像指定保留谁。 */
export function MergeBar({ picked, target, merging, onTarget, onMerge, onClear }: MergeBarProps) {
  const enough = picked.length > 1
  const lost = [...new Set(picked.map((p) => p.name).filter((name) => name && name !== target.name))]
  return (
    <div role="toolbar" aria-label="合并人物" className="pop-in absolute left-1/2 top-3 z-20 max-w-[calc(100%-24px)] -translate-x-1/2 rounded-2xl bg-raised p-2 shadow-pop">
      <div className="flex items-center gap-2.5">
        <div role="radiogroup" aria-label="合并后保留的目标人物" className="flex min-w-0 gap-1 overflow-x-auto p-1">
          {picked.map((person) => {
            const on = person.personId === target.personId
            return (
              <button key={person.personId} type="button" role="radio" aria-checked={on} onClick={() => onTarget(person.personId)}
                title={on ? `目标人物：${personLabel(person)}` : `改为合并到 ${personLabel(person)}`}
                className={cx('relative shrink-0 rounded-full', on ? 'ring-2 ring-accent' : 'opacity-70 hover:opacity-100')}>
                <FaceThumb path={person.coverThumbPath} className="h-10 w-10 rounded-full" />
                {on && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-accent px-1.5 text-[10px] leading-[14px] text-on-accent">目标</span>}
              </button>
            )
          })}
        </div>
        <Button variant="primary" icon={Merge} disabled={!enough || merging} onClick={onMerge} className="min-w-0 !shrink">
          <span className="truncate">{enough ? `合并选中的 ${fmt(picked.length)} 个人物到「${personLabel(target)}」` : '再选至少 1 个人物即可合并'}</span>
        </Button>
        <Button variant="ghost" icon={X} aria-label="取消选中" title="取消选中（Esc）" onClick={onClear} />
      </div>
      {enough && (
        <p className="px-1.5 pt-1.5 text-xs text-muted">
          单击头像更换目标人物。
          {lost.length > 0 && <span className="text-src-plot">合并后不再保留名字：{lost.join('、')}。</span>}
        </p>
      )}
    </div>
  )
}
