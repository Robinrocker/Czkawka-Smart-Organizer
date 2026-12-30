import { Bot, CheckCheck, ListChecks, SendHorizontal, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Intake } from '../hooks/useIntake'
import { usePref } from '../hooks/usePref'
import { isManual } from '../lib/intake'
import { cx, fmt } from '../lib/utils'
import type { IntakeAdvisor, IntakeChatMessage, IntakeState } from '../types'
import { Button, Segmented } from './ui'

const ADVISORS: Array<{ value: IntakeAdvisor; label: string }> = [
  { value: 'qwen4', label: 'Qwen4-35B 军师' }, { value: 'chat4b', label: 'Chat4B 快速' },
]
const PROMPTS = ['按人物名归类，无名查番号，少于3次不建目录', '检查无字幕标记的视频', '只勾选高置信度条目']

interface IntakeChatProps {
  /** 面板是否展开；收起时保持挂载 */
  open: boolean
  intake: Intake
  state: IntakeState
  /** 正在运行的军师任务的进度文字 */
  thinking?: string
  webReady: boolean
  allowWeb: boolean
  onAllowWeb(on: boolean): void
  onOpenSettings(): void
  onClose(): void
}

export function IntakeChat({ open, intake, state, thinking, webReady, allowWeb, onAllowWeb, onOpenSettings, onClose }: IntakeChatProps) {
  const [advisorModel, setAdvisor] = usePref<IntakeAdvisor>('intakeAdvisor', 'qwen4')
  const [checkHardsub, setHardsub] = usePref('intakeHardsub', false)
  const [draft, setDraft] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const { asking, webBlocked, busy } = intake
  const { chatHistory, hasPending } = state

  // 新消息、思考状态与待确认卡片出现，或重新展开面板时，滚到最下面
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' })
  }, [open, chatHistory.length, asking, hasPending, webBlocked.length])

  // 输入框随内容长高，最多约 6 行
  useLayoutEffect(() => {
    const el = input.current!
    el.style.height = 'auto'
    if (el.scrollHeight) el.style.height = `${Math.min(140, el.scrollHeight + 2)}px`
  }, [draft])

  const send = async () => {
    const message = draft.trim()
    if (!message || busy) return
    setDraft('')
    const answered = await intake.ask({ message, advisorModel, allowWeb: allowWeb && webReady, checkHardsub })
    // 没有得到回复：把原文放回输入框，除非用户已经在写新的
    if (!answered) setDraft((now) => now || message)
  }

  return (
    <>
      <header className="shrink-0 space-y-2 border-b border-line px-4 py-2">
        <div className="flex items-center gap-2">
          <Segmented label="军师模型" value={advisorModel} options={ADVISORS} onChange={setAdvisor} />
          <Button variant="ghost" icon={X} aria-label="收起军师面板" title="收起军师面板" onClick={onClose} className="-mr-2 ml-auto" />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <label className={cx('flex items-center gap-1.5', !webReady && 'text-muted')} title="走已配置的 Serper / Tavily API，只发送番号本身；生成方案时同样生效">
            <input type="checkbox" checked={allowWeb && webReady} disabled={!webReady} onChange={(e) => onAllowWeb(e.target.checked)} className="accent-accent" />
            允许联网查番号
          </label>
          <label className="flex items-center gap-1.5" title="抽取视频画面，识别烧录在画面里的字幕；比只看外挂与内封字幕慢">
            <input type="checkbox" checked={checkHardsub} onChange={(e) => setHardsub(e.target.checked)} className="accent-accent" />
            检测视频字幕（含画面抽帧）
          </label>
        </div>
        {!webReady && (
          <p className="text-xs text-muted">
            尚未配置搜索 API，仅使用本地资料。<button type="button" onClick={onOpenSettings} className="text-accent hover:underline">去设置</button>
          </p>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!chatHistory.length && !asking && (
          <div className="flex flex-col items-center px-4 py-8 text-center">
            <Bot size={26} strokeWidth={1.5} className="text-faint" aria-hidden />
            <p className="mt-2 font-medium">告诉军师你想怎么归类</p>
            <p className="mt-1 max-w-[34ch] text-xs text-muted">它会先推演一份方案给你核对，确认后才更新左侧计划。对话不会移动文件。</p>
          </div>
        )}
        <div role="log" aria-label="与军师的对话" className="space-y-3">
          {chatHistory.map((message, i) => <Bubble key={i} message={message} />)}
          {asking && <Bubble message={{ role: 'user', content: asking }} />}
          {asking && (
            <div className="flex w-fit max-w-[88%] items-center gap-2.5 rounded-2xl rounded-bl-md border border-line bg-raised px-3.5 py-2.5 text-muted shadow-card">
              <span className="flex gap-1" aria-hidden>
                {[0, 160, 320].map((delay) => <span key={delay} className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" style={{ animationDelay: `${delay}ms` }} />)}
              </span>
              <span className="min-w-0 break-words text-xs">{thinking || '正在思考…'}</span>
            </div>
          )}
          {webBlocked.length > 0 && (
            <Bubble message={{ role: 'system', content: `部分联网来源不可用：${webBlocked.map(({ source, reason }) => `${source}（${reason}）`).join('、')}` }} />
          )}
        </div>
        {hasPending && !asking && <PendingCard state={state} disabled={busy} onApply={intake.applyPending} />}
        <div ref={end} />
      </div>

      <footer data-chat-input className="shrink-0 border-t border-line px-4 pb-3 pt-2.5">
        <div role="group" aria-label="快捷指令" className="flex flex-wrap gap-1.5">
          {PROMPTS.map((text) => (
            <button key={text} type="button" title="填入输入框" onClick={() => {
              setDraft(text)
              input.current?.focus()
            }} className="max-w-full truncate rounded-full border border-line px-2.5 py-1 text-xs text-muted transition-colors hover:bg-hover hover:text-fg">
              {text}
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-end gap-2">
          <textarea ref={input} rows={2} value={draft} aria-label="给军师的消息" placeholder="说说归类的原则，或指定某几项放到哪里"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void send()
            }}
            className="field resize-none py-2" />
          <Button variant="primary" icon={SendHorizontal} aria-label="发送" title={busy ? '等当前任务完成后再发送' : '发送（Enter）'}
            disabled={busy || !draft.trim()} onClick={() => void send()} className="!h-9 !w-9" />
        </div>
        <p className="mt-1.5 text-2xs text-faint">Enter 发送，Shift+Enter 换行</p>
      </footer>
    </>
  )
}

function Bubble({ message: { role, content, timestamp } }: { message: IntakeChatMessage }) {
  if (role === 'system') {
    return <p className="selectable mx-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-lg bg-hover px-3 py-1 text-center text-xs text-muted">{content}</p>
  }
  const at = timestamp ? new Date(timestamp) : undefined
  const time = at && !Number.isNaN(at.getTime()) ? at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''
  const mine = role === 'user'
  return (
    <div className={cx('flex flex-col', mine ? 'items-end' : 'items-start')}>
      <p className={cx('selectable w-fit max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5',
        mine ? 'rounded-br-md bg-accent text-on-accent' : 'rounded-bl-md border border-line bg-raised shadow-card')}>
        <span className="sr-only">{mine ? '我：' : '军师：'}</span>{content}
      </p>
      {time && <span className="mt-1 px-1 text-2xs tabular-nums text-faint">{time}</span>}
    </div>
  )
}

function PendingCard({ state, disabled, onApply }: { state: IntakeState; disabled: boolean; onApply(overwriteManual: boolean): Promise<void> }) {
  const [overwrite, setOverwrite] = useState(false)
  const manual = state.plans.filter(isManual).length
  return (
    <section aria-label="待确认方案预览" className="pop-in mt-4 rounded-2xl border border-accent/40 bg-accent/[0.08] p-4">
      <h2 className="flex items-center gap-2 font-semibold"><ListChecks size={16} className="text-accent" aria-hidden />待确认方案预览</h2>
      <p className="selectable mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5">{state.pendingSummary || '军师已排好新的去向。'}</p>
      {manual > 0 && (
        <label className="mt-2.5 flex items-center gap-2 text-xs">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="accent-accent" />
          同时覆盖我手动指定的条目（共 {fmt(manual)} 项）
        </label>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button variant="primary" icon={CheckCheck} disabled={disabled} onClick={() => void onApply(overwrite && manual > 0)}>立即应用方案</Button>
        <span className="text-xs text-muted">现在仅保留预览，不应用就不会改动左侧计划。</span>
      </div>
    </section>
  )
}
