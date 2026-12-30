import { KeyRound, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import type { SearchApiState } from '../hooks/useSearchApi'
import { api } from '../lib/ipc'
import { cx, errorText } from '../lib/utils'
import type { SearchApiKeys } from '../types'
import { useToast } from './Toast'
import { Button, Group } from './ui'

type Provider = 'serper' | 'tavily'

const PROVIDERS: Array<{ id: Provider; name: string }> = [
  { id: 'serper', name: 'Serper' },
  { id: 'tavily', name: 'Tavily' },
]
const EMPTY = { serper: '', tavily: '' }
const APPEND_HINT = '输入要追加的新 Key（支持多个，每行一个或逗号分隔），保存后自动追加到列表末尾，不覆盖已有 Key'

/** 换行、空白、中英文逗号都视为分隔，统一成每行一个再提交 */
const normalizeKeys = (text: string) => text.split(/[\s,，]+/).filter(Boolean).join('\n')

/** Key 只写不读：界面只拿到脱敏预览，保存后立即清空输入框。 */
export function SearchApiCard({ status, error, refresh }: SearchApiState) {
  const notify = useToast()
  const [draft, setDraft] = useState(EMPTY)
  const [confirming, setConfirming] = useState<Provider>()
  const [busy, setBusy] = useState(false)

  // 旧后端不返回脱敏列表，也会忽略 append 而直接替换；已有 Key 时禁止提交，避免误覆盖
  const appendUnsafe = PROVIDERS.some(({ id }) =>
    normalizeKeys(draft[id]) && status?.[`${id}Configured`] && !status[`${id}Masks`])

  const submit = async (keys: SearchApiKeys, done: string) => {
    setBusy(true)
    try {
      await api.saveSearchApiKeys(keys)
      notify('ok', done)
      return true
    } catch (err) {
      notify('error', `保存搜索 API 失败：${errorText(err)}`)
      return false
    } finally {
      await refresh()
      setBusy(false)
    }
  }
  const save = async () => {
    const serperKey = normalizeKeys(draft.serper)
    const tavilyKey = normalizeKeys(draft.tavily)
    // 只提交填写了的 Key，留空的保持原样
    const ok = await submit({ ...(serperKey && { serperKey }), ...(tavilyKey && { tavilyKey }), append: true }, '新 Key 已追加')
    if (ok) setDraft(EMPTY)
  }
  const clear = async (id: Provider, name: string) => {
    if (confirming !== id) return setConfirming(id)
    setConfirming(undefined)
    await submit(id === 'serper' ? { clearSerper: true } : { clearTavily: true }, `已清空 ${name} Key`)
  }
  const remove = (id: Provider, index: number, name: string) =>
    submit(id === 'serper' ? { removeSerperIndex: index } : { removeTavilyIndex: index }, `已删除 1 个 ${name} Key`)

  return (
    <Group title="搜索 API（Serper / Tavily）">
      <div className="py-3">
        <p className="text-xs text-muted">配置任意一家即可。「查番号生成剧情」只发送番号。「联网头像」支持 Serper / Tavily（优先 Serper，额度用尽自动切换 Tavily），仅发送演员名。「联网换头像」换一批时还会发送补充关键词。同一家有多个 Key 时，额度用尽自动切换到下一个。</p>
        {error && (
          <p className="mt-2 flex items-center gap-2 text-xs text-danger">
            <span className="min-w-0 break-words">读取配置失败：{error}</span>
            <button type="button" onClick={() => void refresh()} className="shrink-0 text-accent hover:underline">重试</button>
          </p>
        )}
        <form autoComplete="off" onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}>
          {PROVIDERS.map(({ id, name }) => {
            const configured = status?.[`${id}Configured`]
            const masks = status?.[`${id}Masks`]
            // 旧后端没有脱敏列表，退回单条预览；「等 N 个」已在徽章里展示，这里去掉
            const masked = status?.[`${id}Masked`]?.replace(/ 等 \d+ 个$/, '')
            const count = status?.[`${id}Count`]
            return (
              <div key={id} className="mt-3">
                <div className="flex items-center gap-2">
                  <label htmlFor={`key-${id}`} className="font-medium">{name}</label>
                  <span className={cx('inline-flex items-center gap-1.5 text-xs', configured ? 'text-ok' : 'text-faint')}>
                    <span className={cx('h-1.5 w-1.5 rounded-full', configured ? 'bg-ok' : 'bg-faint')} aria-hidden />
                    {!status ? '状态未知' : configured ? (count ? `已配置 ${count} 个 Key` : '已配置') : '未配置'}
                  </span>
                  {configured && !masks && masked && <span className="font-mono text-xs text-muted">· {masked}</span>}
                </div>
                {!!masks?.length && (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {masks.map((mask, i) => (
                      <li key={`${i}-${mask}`} className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pl-2.5 pr-1 font-mono text-xs text-muted">
                        {mask}
                        <button type="button" disabled={busy} onClick={() => void remove(id, i, name)}
                          title="删除此 Key" aria-label={`删除第 ${i + 1} 个 ${name} Key（${mask}）`}
                          className="rounded-full p-0.5 hover:text-danger disabled:opacity-50">
                          <X size={12} aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-1.5 flex gap-2">
                  {/* textarea 没有 password 类型，用 text-security 保持输入内容不明文显示 */}
                  <textarea id={`key-${id}`} rows={3} autoComplete="off" spellCheck={false} value={draft[id]}
                    placeholder={APPEND_HINT}
                    onChange={(e) => setDraft((d) => ({ ...d, [id]: e.target.value }))}
                    className="field resize-none py-2 font-mono text-xs [-webkit-text-security:disc]" />
                  <Button variant="danger" icon={Trash2} disabled={busy || !configured} className="h-9"
                    onClick={() => void clear(id, name)} onBlur={() => setConfirming(undefined)}>
                    {confirming === id ? '确认清空' : '清空全部'}
                  </Button>
                </div>
              </div>
            )
          })}
          {appendUnsafe && <p className="mt-2 text-xs text-danger">当前后端版本不支持追加，保存会覆盖已有 Key，已禁用；请先更新后端。</p>}
          <div className="mt-3 flex items-center gap-3">
            <Button type="submit" variant="primary" icon={KeyRound} disabled={busy || !status || appendUnsafe || !(normalizeKeys(draft.serper) || normalizeKeys(draft.tavily))}>追加保存 Key</Button>
            {status?.configPath && <span title={status.configPath} className="min-w-0 truncate font-mono text-2xs text-faint">{status.configPath}</span>}
          </div>
        </form>
      </div>
    </Group>
  )
}
