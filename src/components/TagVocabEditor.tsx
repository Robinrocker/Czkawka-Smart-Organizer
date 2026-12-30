import { Plus, Search, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { api } from '../lib/ipc'
import { cx, errorText, fmt, sameTag } from '../lib/utils'
import type { VocabTag } from '../types'
import { useToast } from './Toast'
import { Button, Group } from './ui'

/** 与 media_tag_engine.py 的 _TAG_MAX 一致，更长的标签会被引擎丢弃 */
const TAG_MAX = 24
const COLUMNS = 'grid grid-cols-[130px_minmax(0,1fr)_100px_32px] items-center gap-1.5'

type Row = VocabTag & { id: number }

const plain = (rows: Row[]): VocabTag[] =>
  rows.map(({ tag, prompt, category }) => ({ tag: tag.trim(), prompt: prompt.trim(), category: category.trim() }))

export function TagVocabEditor() {
  const notify = useToast()
  const categoryList = useId()
  const nextId = useRef(0)
  const [saved, setSaved] = useState<Row[]>()
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState<VocabTag>({ tag: '', prompt: '', category: '' })
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const list = (await api.tagVocab()).map((v) => ({ ...v, id: nextId.current++ }))
      setSaved(list)
      setRows(list)
      setError('')
    } catch (err) {
      setError(errorText(err))
    }
  }, [])
  useEffect(() => void load(), [load])

  const dirty = useMemo(() => !!saved && JSON.stringify(plain(rows)) !== JSON.stringify(plain(saved)), [rows, saved])
  const categories = useMemo(() => [...new Set(rows.map((r) => r.category.trim()).filter(Boolean))], [rows])
  const problem = useMemo(() => {
    const seen = new Set<string>()
    for (const { tag } of plain(rows)) {
      if (!tag) return '有标签名为空的行'
      if (seen.has(tag.toLowerCase())) return `标签「${tag}」重复`
      seen.add(tag.toLowerCase())
    }
    return rows.length ? '' : '词库不能为空'
  }, [rows])
  const needle = filter.trim().toLowerCase()
  const shown = needle ? rows.filter((r) => [r.tag, r.prompt, r.category].some((v) => v.toLowerCase().includes(needle))) : rows
  const duplicate = rows.some((r) => sameTag(r.tag.trim(), draft.tag.trim()))

  const patch = (id: number, part: Partial<VocabTag>) => setRows((list) => list.map((r) => (r.id === id ? { ...r, ...part } : r)))
  const add = () => {
    const tag = draft.tag.trim()
    if (!tag || duplicate) return
    // 与引擎的缺省规则一致：提示词缺省用标签名，分类缺省为「自定义」
    setRows([{ id: nextId.current++, tag, prompt: draft.prompt.trim() || tag, category: draft.category.trim() || '自定义' }, ...rows])
    setDraft({ tag: '', prompt: '', category: draft.category })
    setFilter('')
  }
  const save = async () => {
    setSaving(true)
    try {
      await api.saveTagVocab(plain(rows))
      notify('ok', `标签词库已保存，共 ${fmt(rows.length)} 个标签；重新运行向量秒打标后生效`)
      await load()
    } catch (err) {
      notify('error', `保存标签词库失败：${errorText(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const cell = 'field h-8 !px-2 text-xs'
  return (
    <Group title="自定义标签词库">
      <div className="py-3">
        <p className="text-xs text-muted">向量秒打标从这份词库里挑选标签。提示词描述画面内容，中英文都写效果更好。</p>
        {error && (
          <p className="mt-2 flex items-center gap-2 text-xs text-danger">
            <span className="min-w-0 break-words">读取词库失败：{error}</span>
            <button type="button" onClick={() => void load()} className="shrink-0 text-accent hover:underline">重试</button>
          </p>
        )}
        {saved && !saved.length && (
          <p className="mt-2 rounded-lg bg-src-plot/[0.12] px-3 py-2 text-xs text-src-plot">
            还没有自定义词库，当前使用引擎内置标签。保存后，向量秒打标只使用这里列出的标签，内置标签不再参与，请一次把需要的都加齐。
          </p>
        )}
        {saved && (
          <>
            <form className={cx(COLUMNS, 'mt-3')} onSubmit={(e) => {
              e.preventDefault()
              add()
            }}>
              <input value={draft.tag} maxLength={TAG_MAX} aria-label="新标签名" placeholder="新标签" spellCheck={false}
                onChange={(e) => setDraft({ ...draft, tag: e.target.value })} className={cell} />
              <input value={draft.prompt} aria-label="新标签的提示词" placeholder="提示词，留空则使用标签名" spellCheck={false}
                onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} className={cell} />
              <input value={draft.category} list={categoryList} aria-label="新标签的分类" placeholder="分类" spellCheck={false}
                onChange={(e) => setDraft({ ...draft, category: e.target.value })} className={cell} />
              <Button type="submit" variant="primary" icon={Plus} aria-label="添加标签" title={duplicate ? '词库里已有同名标签' : '添加标签'}
                disabled={!draft.tag.trim() || duplicate} />
            </form>
            <datalist id={categoryList}>{categories.map((c) => <option key={c} value={c} />)}</datalist>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-xs tabular-nums text-faint">
                {needle ? `匹配 ${fmt(shown.length)} / ${fmt(rows.length)} 个标签` : `共 ${fmt(rows.length)} 个标签`}
              </span>
              <div className="relative w-52">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-[9px] text-faint" aria-hidden />
                <input value={filter} aria-label="查找词库" placeholder="查找标签、提示词或分类" spellCheck={false}
                  onChange={(e) => setFilter(e.target.value)} className="field h-[30px] pl-7 text-xs" />
              </div>
            </div>
            <div className={cx(COLUMNS, 'mt-2 px-1 text-2xs text-faint')}><span>标签</span><span>提示词</span><span>分类</span><span /></div>
            <ul className="mt-1 max-h-80 overflow-y-auto rounded-lg border border-line p-1">
              {shown.map((r) => (
                <li key={r.id} className={cx(COLUMNS, 'py-0.5')}>
                  <input value={r.tag} maxLength={TAG_MAX} aria-label="标签" spellCheck={false} onChange={(e) => patch(r.id, { tag: e.target.value })} className={cell} />
                  <input value={r.prompt} title={r.prompt} aria-label={`${r.tag} 的提示词`} spellCheck={false}
                    onChange={(e) => patch(r.id, { prompt: e.target.value })} className={cell} />
                  <input value={r.category} list={categoryList} aria-label={`${r.tag} 的分类`} spellCheck={false}
                    onChange={(e) => patch(r.id, { category: e.target.value })} className={cell} />
                  <Button variant="ghost" icon={Trash2} aria-label={`删除标签 ${r.tag}`} title="从词库中删除" onClick={() => setRows(rows.filter((x) => x.id !== r.id))} />
                </li>
              ))}
              {!shown.length && <li className="py-6 text-center text-xs text-faint">{rows.length ? '没有匹配的标签' : '在上方添加第一个标签'}</li>}
            </ul>
            <div className="mt-3 flex items-center justify-end gap-2">
              {dirty && <span className={cx('mr-auto text-xs', problem ? 'text-danger' : 'text-muted')}>{problem || '词库有未保存的改动'}</span>}
              <Button disabled={!dirty || saving} onClick={() => setRows(saved)}>放弃改动</Button>
              <Button variant="primary" disabled={!dirty || !!problem || saving} onClick={() => void save()}>保存词库</Button>
            </div>
          </>
        )}
      </div>
    </Group>
  )
}
