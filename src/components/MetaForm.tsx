import { Fragment, useEffect, useRef, type KeyboardEvent } from 'react'
import { YEAR_RANGE, yearInvalid, type MetaDraft, type MetaField } from '../lib/metadata'
import { cx } from '../lib/utils'
import type { MosaicStatus } from '../types'
import { Segmented } from './ui'

const MOSAIC_OPTIONS: Array<{ value: MosaicStatus; label: string }> = [{ value: '', label: '未知' }, { value: 'censored', label: '有码' }, { value: 'uncensored', label: '无码' }]

const FIELDS: Array<{ field: Exclude<MetaField, 'mosaicStatus'>; label: string; placeholder: string; rows?: number }> = [
  { field: 'actor', label: '演员', placeholder: '多人用顿号分隔' },
  { field: 'releaseYear', label: '发行年份', placeholder: YEAR_RANGE.join('–') },
  { field: 'plotSummary', label: '剧情简介', placeholder: '留空则清除剧情简介', rows: 8 },
  { field: 'caption', label: '画面描述', placeholder: '留空则清除画面描述', rows: 5 },
]

interface MetaFormProps {
  draft: MetaDraft
  /** 有码 / 无码只用于视频 */
  video: boolean
  /** 打开后定位到这一项；接着编辑上次的草稿时不抢焦点 */
  focus?: MetaField
  saving: boolean
  onChange(draft: MetaDraft): void
  onSave(): void
}

/** 演员、发行年份、有码 / 无码、剧情简介与画面描述的编辑表单；Esc 由详情栏处理。 */
export function MetaForm({ draft, video, focus, saving, onChange, onSave }: MetaFormProps) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focus) return
    const el = root.current!.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name=${focus}]`)!
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [focus])
  const invalid = yearInvalid(draft)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (!e.repeat) onSave()
  }
  return (
    <div ref={root} role="group" aria-label="编辑信息" onKeyDown={onKeyDown} className="space-y-3 border-t border-line px-4 py-3">
      {FIELDS.map(({ field, label, placeholder, rows }) => {
        const shared = {
          name: field, value: draft.now[field], placeholder, spellCheck: false, readOnly: saving,
          onChange: (e: { target: { value: string } }) => onChange({ ...draft, now: { ...draft.now, [field]: e.target.value } }),
        }
        if (field === 'releaseYear') {
          // 不用 type=number：输入不完整时它会交出空串，被当成清空
          return (
            <Fragment key={field}>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-muted">{label}</span>
                <span className="flex items-center gap-2">
                  <input {...shared} inputMode="numeric" maxLength={4} aria-invalid={invalid} className={cx('field h-8 !w-28 tabular-nums', invalid && '!border-danger')} />
                  <span role={invalid ? 'alert' : undefined} className={cx('text-2xs', invalid ? 'text-danger' : 'text-faint')}>
                    {invalid ? `请填 ${YEAR_RANGE.join('–')} 之间的年份` : '留空则清除，用来推算拍摄时年龄'}
                  </span>
                </span>
              </label>
              {video && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted">有码 / 无码</span>
                  <Segmented label="有码 / 无码" value={draft.now.mosaicStatus} options={MOSAIC_OPTIONS}
                    onChange={(mosaicStatus) => !saving && onChange({ ...draft, now: { ...draft.now, mosaicStatus } })} />
                </div>
              )}
            </Fragment>
          )
        }
        return (
          <label key={field} className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted">{label}</span>
            {rows ? <textarea {...shared} rows={rows} className="field block resize-y py-2 leading-[1.7]" /> : <input {...shared} className="field h-8" />}
          </label>
        )
      })}
      <p className="text-2xs text-faint">保存后自动人工锁定，AI 任务不会覆盖演员、{video && '有码 / 无码、'}剧情与画面描述。</p>
    </div>
  )
}
