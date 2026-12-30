import { RotateCcw, ScanSearch, TextCursorInput, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useAvscanSearch } from '../hooks/useAvscanSearch'
import { useVideoFrame } from '../hooks/useVideoFrame'
import { codeWithActors, fileProblem, normalizeCode, splitPath, stemProblem, withCodePrefix } from '../lib/rename'
import { cx } from '../lib/utils'
import type { MediaItem } from '../types'
import { AvscanResults } from './AvscanResults'
import { Button, Dialog } from './ui'
import { VideoFrameViewer } from './VideoFrameViewer'

/** 不传的部分不改动 */
export interface MediaRename {
  /** 不含扩展名 */
  newStem?: string
  renameCompanions: boolean
  /** 写入元数据并人工锁定 */
  code?: string
}

interface RenameMediaModalProps {
  /** 改名成功后会换成新路径；番号没写成时弹窗仍开着，重试不会再找旧文件 */
  item: MediaItem
  /** 失败时抛出，由弹窗就地提示 */
  onSubmit(item: MediaItem, change: MediaRename): Promise<void>
  onClose(): void
}

/** 看着视频画面核对番号，人工修改文件名与番号。抽帧只读，提交后才改动文件与索引。 */
export function RenameMediaModal({ item, onSubmit, onClose }: RenameMediaModalProps) {
  const video = item.fileType === 'video'
  const { dir, stem: oldStem, ext } = splitPath(item.fullPath)
  const view = useVideoFrame(item)
  const avscan = useAvscanSearch(item, view.frame)
  const [stem, setStem] = useState(oldStem)
  const [codeText, setCodeText] = useState(() => normalizeCode(item.code))
  const [companions, setCompanions] = useState(true)
  const [writeCode, setWriteCode] = useState(true)
  const [busy, setBusy] = useState<'' | 'frame' | 'saving'>('')
  const [error, setError] = useState('')
  /** 提交失败过：可能只差锁定这一步，允许原样重试 */
  const [failed, setFailed] = useState(false)
  const id = useId()
  const codeRef = useRef<HTMLInputElement>(null)
  const stemRef = useRef<HTMLInputElement>(null)
  // Dialog 会把焦点给第一个输入框，也就是进度条；这里改到要填写的那一格
  useEffect(() => (item.code ? stemRef : codeRef).current?.focus(), [])

  const code = normalizeCode(codeText)
  const renamed = stem !== oldStem
  // 只改番号时不必理会原文件名是否规范
  const problem = renamed ? stemProblem(stem, ext) : ''
  const savesCode = writeCode && !!code
  const dirty = renamed || (savesCode && code !== normalizeCode(item.code))
  const ready = !busy && !problem && (dirty || (failed && savesCode))
  const actors = codeWithActors('', item.actor)
  // 内容改了，上次的报错就不再适用
  const editStem = (next: string) => {
    setStem(next)
    setError('')
  }
  const fill = (next: string) => {
    editStem(next)
    stemRef.current?.focus()
  }
  /** 上一次放到文件名开头的番号：换候选时要替换它，而不是再加一个 */
  const lastPrefix = useRef('')
  const fillPrefix = (next: string) => {
    const old = lastPrefix.current
    fill(withCodePrefix(stem, next, old && stem.startsWith(old) ? old : item.code))
    lastPrefix.current = next
  }
  const pick = (found: string) => {
    setCodeText(normalizeCode(found))
    setError('')
  }

  const submit = async () => {
    if (!ready) return
    setError('')
    try {
      setBusy('frame')
      await view.idle()
      setBusy('saving')
      await onSubmit(item, { ...(renamed && { newStem: stem }), renameCompanions: companions, ...(savesCode && { code }) })
    } catch (err) {
      setError(fileProblem(err, item))
      setFailed(true)
      setBusy('')
      return
    }
    onClose()
  }
  const onEnter = (e: KeyboardEvent) => {
    // 输入法选词时的回车不提交
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    void submit()
  }
  const close = () => {
    if (!busy) onClose()
  }
  const link = 'text-xs text-accent hover:underline disabled:pointer-events-none disabled:opacity-45'
  const title = video ? '抽帧 / 改名' : '重命名'
  const image = item.fileType === 'image'
  // 抽帧中或抽帧失败时，显示的不是所选时刻的画面，不能拿去搜
  const searchable = image || (!!view.frame && !view.loading && !view.error)
  const avscanButton = (
    <Button variant="primary" icon={ScanSearch} disabled={!!busy || avscan.loading || !searchable} onClick={() => void avscan.search()}
      title={`由 v4.0 原生引擎把${video ? '当前这一帧' : '这张图片'}直接上传到 avscan.cc 比对，不发送文件名与路径`} className="!h-7 !px-2.5 text-xs">
      {avscan.loading ? '正在搜番号…' : `用此${video ? '帧' : '图'}搜番号 (AVScan)`}
    </Button>
  )
  const avscanResults = (
    <AvscanResults search={avscan} at={view.frame?.timestampSec} code={code} disabled={!!busy} onPick={pick}
      onPickPrefix={(found) => {
        pick(found)
        fillPrefix(normalizeCode(found))
      }} />
  )

  return (
    <Dialog label={title} onClose={close}
      className={cx('pop-in m-auto max-w-none overflow-hidden rounded-2xl', video ? 'w-[min(920px,calc(100vw-48px))]' : 'w-[min(680px,calc(100vw-48px))]')}>
      <div className={cx('flex max-h-[calc(100vh-40px)] flex-col', video && 'h-[800px]')}>
        <header className="flex items-center gap-3 px-5 pb-2 pt-3">
          <h2 className="shrink-0 text-base font-semibold">{title}</h2>
          <p title={item.fullPath} className="min-w-0 flex-1 truncate text-xs text-faint">{splitPath(item.fullPath).name}</p>
          <Button variant="ghost" icon={X} aria-label="关闭" disabled={!!busy} onClick={close} className="-mr-2" />
        </header>
        {video && (
          <div className="flex min-h-0 flex-1 flex-col px-5 pb-3">
            <VideoFrameViewer view={view} disabled={!!busy} action={avscanButton} />
            {avscanResults}
          </div>
        )}
        {image && (
          <div className="shrink-0 px-5 pb-3">
            <div className="flex items-center gap-3">
              {avscanButton}<span className="min-w-0 truncate text-xs text-faint">不知道番号时，可上传这张图片比对</span>
            </div>
            {avscanResults}
          </div>
        )}

        <div className={cx('shrink-0 space-y-2.5 px-5 pb-3', video && 'border-t border-line pt-3')}>
          <p className="flex gap-2 text-xs text-faint">
            <span className="shrink-0">所在目录</span><span title={dir} className="selectable min-w-0 truncate">{dir}</span>
          </p>
          <div className="grid grid-cols-[270px_minmax(0,1fr)] gap-x-4">
            <div>
              <label htmlFor={`${id}-code`} className="mb-1 flex h-5 items-center text-xs font-medium text-muted">番号</label>
              <div className="flex gap-1.5">
                <input ref={codeRef} id={`${id}-code`} value={codeText} disabled={!!busy} spellCheck={false} autoComplete="off" placeholder="如 ABC-123"
                  onChange={(e) => {
                    setCodeText(e.target.value)
                    setError('')
                  }} onBlur={() => setCodeText(code)} onKeyDown={onEnter}
                  className={cx('field h-8 min-w-0 flex-1 font-mono', codeText && 'uppercase')} />
                <Button icon={TextCursorInput} disabled={!!busy || !code} onClick={() => fillPrefix(code)}
                  title="放到文件名开头；开头已有番号时替换" className="!px-2 text-xs">填入文件名开头</Button>
              </div>
            </div>
            <div className="min-w-0">
              <div className="mb-1 flex h-5 items-center gap-3">
                <label htmlFor={`${id}-stem`} className="flex-1 text-xs font-medium text-muted">新文件名（不含扩展名）</label>
                {actors && (
                  <button type="button" disabled={!!busy || !code} title={code ? `填入「${codeWithActors(code, item.actor)}」` : '先填写番号'}
                    onClick={() => fill(codeWithActors(code, item.actor))} className={link}>番号 + 演员</button>
                )}
                <button type="button" disabled={!!busy || !renamed} onClick={() => fill(oldStem)} className={cx(link, 'inline-flex items-center gap-1')}>
                  <RotateCcw size={11} aria-hidden />恢复原名
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <input ref={stemRef} id={`${id}-stem`} value={stem} disabled={!!busy} spellCheck={false} autoComplete="off"
                  aria-invalid={!!problem} aria-describedby={`${id}-preview`}
                  onChange={(e) => editStem(e.target.value)} onKeyDown={onEnter}
                  className={cx('field h-8 min-w-0 flex-1', problem && '!border-danger')} />
                {ext && <span title="扩展名不可修改" className="flex h-8 shrink-0 items-center rounded-lg bg-hover px-2.5 font-mono text-xs text-muted">{ext}</span>}
              </div>
            </div>
          </div>
          <p id={`${id}-preview`} role={problem ? 'alert' : undefined} className="max-h-[51px] overflow-y-auto break-all text-xs">
            {problem ? <span className="text-danger">{problem}</span> : (
              <><span className="text-faint">{renamed ? '将保存为　' : '文件名不变　'}</span><span className={cx('selectable', renamed && 'font-medium')}>{stem}{ext}</span></>
            )}
          </p>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={companions} disabled={!!busy} onChange={(e) => setCompanions(e.target.checked)} className="accent-accent" />
              同步重命名同名伴随文件（.srt / .ass / .nfo 等）
            </label>
            <label title="锁定后，AI 任务不再覆盖这个文件的演员、剧情与画面描述" className={cx('flex items-center gap-1.5', !code && 'text-faint')}>
              <input type="checkbox" checked={savesCode} disabled={!!busy || !code} onChange={(e) => setWriteCode(e.target.checked)} className="accent-accent" />
              将番号写入元数据并锁定
            </label>
            {!code && item.code && <span className="text-faint">番号留空不会清除已记录的 {item.code}</span>}
          </div>
          {error && <p role="alert" className="selectable max-h-[68px] overflow-y-auto break-all rounded-lg bg-danger/[0.08] px-2.5 py-1.5 text-xs text-danger">{error}</p>}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button disabled={!!busy} onClick={close}>取消</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void submit()} className="min-w-[96px]">
            {busy === 'frame' ? '等待抽帧结束…' : busy ? '正在保存…' : error ? '重试' : renamed ? '确认改名' : '保存番号'}
          </Button>
        </footer>
      </div>
    </Dialog>
  )
}
