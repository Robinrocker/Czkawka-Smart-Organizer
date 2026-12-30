import { ChevronDown, FileX2, FolderPlus, FolderTree, Globe, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useDismiss } from '../hooks/useDismiss'
import { api } from '../lib/ipc'
import { cx, errorText, fmt } from '../lib/utils'
import type { AppConfig } from '../types'
import { useToast } from './Toast'
import { Button } from './ui'

interface ScopeButtonProps {
  config: AppConfig
  onSave(config: AppConfig): Promise<boolean>
  /** 查重必须指定目录，没有「全库」这个选项 */
  requireRoots?: boolean
  /** 清理范围内的失效条目，不传则不显示 */
  purge?: { busy: boolean; disabled: boolean; run(): void }
}

/** 与后端比较路径的规则一致：忽略大小写、斜杠方向与末尾斜杠。 */
const pathKey = (path: string) => path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

/** 目录范围：改动立即保存，媒体库与标签云随 config.roots 自动刷新。 */
export function ScopeButton({ config, onSave, requireRoots, purge }: ScopeButtonProps) {
  const notify = useToast()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // 系统选择框打开期间配置可能已变（如切换主题），保存时以最新的为准
  const latest = useRef(config)
  latest.current = config
  useDismiss(open, box, setOpen)

  const { roots } = config
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }
  const save = (next: string[]) => onSave({ ...latest.current, roots: next })
  const add = () => run(async () => {
    let folder: string | null
    try {
      folder = await api.pickFolder()
    } catch (err) {
      return notify('error', `选择文件夹失败：${errorText(err)}`)
    }
    if (!folder) return
    const key = pathKey(folder)
    const current = latest.current.roots
    if (current.some((r) => pathKey(r) === key)) return notify('info', '这个文件夹已在范围内')
    await save([...current, folder])
  })

  return (
    <div ref={box} className="relative shrink-0">
      <Button icon={roots.length ? FolderTree : Globe} aria-expanded={open} title={requireRoots ? '选择要查重的文件夹，与媒体库共用同一范围' : '选择或切换媒体库的文件夹范围'} onClick={() => setOpen(!open)}>
        范围：{roots.length ? `${fmt(roots.length)} 个目录` : requireRoots ? '未选择' : '全库'}
        <ChevronDown size={14} className={cx('-mr-1 text-faint transition-transform', open && 'rotate-180')} aria-hidden />
      </Button>
      {open && (
        <div role="group" aria-label="文件夹范围" className="pop-in absolute left-0 top-10 z-40 w-96 rounded-xl bg-raised p-3 shadow-pop">
          <p className="px-1 font-medium">文件夹范围</p>
          <p className="mt-0.5 px-1 text-xs text-muted">
            {requireRoots ? '只扫描这些文件夹。范围与媒体库共用，改动会同时影响媒体库的显示。'
              : roots.length ? '媒体库、标签统计和向量打标只处理这些文件夹。' : '当前显示整个索引，添加文件夹后只看其中的内容。'}
          </p>
          {roots.length > 0 && (
            <ul className="mt-2 max-h-64 overflow-y-auto">
              {roots.map((root) => (
                <li key={root} className="flex items-center gap-2 rounded-lg py-0.5 pl-2 pr-0.5 hover:bg-hover">
                  <span className="min-w-0 flex-1 break-all font-mono text-xs">{root}</span>
                  <Button variant="ghost" icon={X} disabled={busy} aria-label={`从范围中移除 ${root}`} title="从范围中移除（不影响文件）"
                    className="!h-7 !w-7" onClick={() => void run(() => save(latest.current.roots.filter((r) => r !== root)))} />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex gap-2">
            <Button variant="primary" icon={FolderPlus} disabled={busy} onClick={() => void add()} className="flex-1">添加文件夹</Button>
            {roots.length > 0 && !requireRoots && (
              <Button icon={Globe} disabled={busy} onClick={() => void run(() => save([]))} className="flex-1">切回全库（清空范围）</Button>
            )}
          </div>
          {purge && (
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pl-1 pt-3">
              <p className="text-xs text-muted">移除{roots.length ? '范围内' : '索引中'}磁盘上已不存在的路径记录</p>
              <Button icon={FileX2} disabled={purge.busy || purge.disabled} title="只清理索引记录，不删除任何磁盘文件"
                onClick={() => {
                  setOpen(false)
                  purge.run()
                }}>{purge.busy ? '正在清理…' : '清理失效条目'}</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
