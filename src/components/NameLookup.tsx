import { Copy } from 'lucide-react'
import { useState } from 'react'
import { useFileActions } from '../hooks/useFileActions'
import type { FacePerson, LookupUnnamedPersonResult } from '../types'

const SOURCES: Record<string, string> = { web: '番号联网', actor: '演员字段', folder: '文件夹名', filename: '文件名' }

interface NameLookupProps {
  person: FacePerson
  persons: FacePerson[]
  /** 最近一次「联网查名字」的结果 */
  result?: LookupUnnamedPersonResult
  /** 已导出的正脸头像，供自行拖到识图网站 */
  exportedPath?: string
  /** 用候选名命名，返回是否成功 */
  onPick(name: string): Promise<boolean>
}

/** 未命名人物的查名结果：候选演员名与已导出的头像。 */
export function NameLookup({ person, persons, result, exportedPath, onPick }: NameLookupProps) {
  const { copyPath } = useFileActions()
  const [saving, setSaving] = useState(false)
  if (!result && !exportedPath) return null
  const pick = async (name: string) => {
    setSaving(true)
    await onPick(name)
    setSaving(false)
  }
  return (
    <div role="group" aria-label="查名结果" className="mt-2 space-y-2 rounded-xl border border-line bg-panel/70 px-3 py-2">
      {result && (
        <div>
          <p role="status" className="text-xs text-muted">
            {result.candidates.length
              ? <>点一个名字即可命名<span className="ml-2 text-faint">联网查过 {result.codesChecked} 个番号，票数越高越可能是本人，请对照头像核对</span></>
              : result.summary || '没有找到候选人名'}
          </p>
          {result.candidates.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {result.candidates.map(({ name, votes, source, sampleCode }) => {
                const exists = persons.some((p) => p.personId !== person.personId && p.name === name)
                return (
                  <button key={name} type="button" disabled={saving} onClick={() => void pick(name)}
                    title={`命名为「${name}」${exists ? '。人物库里已有同名人物，命名后可回到人物墙合并' : ''}`}
                    className="flex h-9 items-center gap-2 rounded-lg border border-line bg-raised px-3 transition hover:border-accent hover:bg-accent/[0.12] disabled:opacity-45">
                    <span className="text-sm font-medium">{name}</span>
                    <span className="text-xs font-medium tabular-nums text-accent">{votes} 票</span>
                    <span className="text-2xs text-faint">{SOURCES[source] ?? source}{sampleCode && <span className="ml-1 font-mono">{sampleCode}</span>}</span>
                    {exists && <span className="rounded bg-src-plot/[0.14] px-1 text-2xs text-src-plot">库中已有</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      {exportedPath && (
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <span className="shrink-0">正脸头像已导出，可自行拖到识图网站查询：</span>
          <span title={exportedPath} className="selectable min-w-0 truncate font-mono text-2xs">{exportedPath}</span>
          <button type="button" aria-label="复制头像路径" title="复制头像路径" onClick={() => void copyPath({ fullPath: exportedPath })}
            className="shrink-0 rounded p-1 text-faint hover:bg-hover hover:text-fg"><Copy size={13} aria-hidden /></button>
        </p>
      )}
    </div>
  )
}
