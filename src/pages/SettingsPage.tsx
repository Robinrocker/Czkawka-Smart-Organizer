import { Database, FolderPlus, FolderSearch, Laptop, Moon, Sun, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SearchApiCard } from '../components/SearchApiCard'
import { TagVocabEditor } from '../components/TagVocabEditor'
import { useToast } from '../components/Toast'
import { Button, Group, Segmented } from '../components/ui'
import type { SearchApiState } from '../hooks/useSearchApi'
import { api } from '../lib/ipc'
import { cx, errorText, fmt } from '../lib/utils'
import type { AppConfig, LibraryStats, ThemeMode } from '../types'

interface SettingsPageProps {
  config: AppConfig
  searchApi: SearchApiState
  /** 当前正显示这一页；页面保持挂载，切走后未保存的改动仍在 */
  active: boolean
  onSave(config: AppConfig): Promise<boolean>
  onTheme(theme: ThemeMode): void
}

const join = (folder: string, file: string) => `${folder.replace(/[\\/]+$/, '')}\\${file}`
const differs = (edits: Partial<AppConfig>, config: AppConfig, key: string) =>
  JSON.stringify(edits[key as keyof AppConfig]) !== JSON.stringify(config[key as keyof AppConfig])

export function SettingsPage({ config, searchApi, active, onSave, onTheme }: SettingsPageProps) {
  const notify = useToast()
  // 只记录改过的字段：其它页面会改目录范围，没动过的跟随最新配置，保存时才不会改回去
  const [edits, setEdits] = useState<Partial<AppConfig>>({})
  const draft = { ...config, ...edits }
  const [saving, setSaving] = useState(false)
  const [stats, setStats] = useState<LibraryStats>()

  useEffect(() => {
    if (active) api.stats(null).then(setStats, () => setStats(undefined))
  }, [config.dbPath, active])

  // 系统选择框打开期间配置可能已变，比较时以最新的为准
  const latest = useRef(config)
  latest.current = config
  /** 改回原值的字段不再算作改动 */
  const patch = (part: (draft: AppConfig) => Partial<AppConfig>) => setEdits((old) => {
    const next = { ...old, ...part({ ...latest.current, ...old }) }
    return Object.fromEntries(Object.entries(next).filter(([key]) => differs(next, latest.current, key)))
  })
  // 主题即时生效并单独保存，不经过这里
  const dirty = Object.keys(edits).some((key) => differs(edits, config, key))

  const pick = async (use: (folder: string) => void) => {
    try {
      const folder = await api.pickFolder()
      if (folder) use(folder)
    } catch (err) {
      notify('error', `选择文件夹失败：${errorText(err)}`)
    }
  }
  const save = async () => {
    setSaving(true)
    const next = {
      ...draft,
      dbPath: draft.dbPath.trim(),
      pythonExe: draft.pythonExe.trim(),
      engineDir: draft.engineDir.trim(),
      theme: config.theme,
    }
    const ok = await onSave(next)
    setSaving(false)
    if (!ok) return
    // 保存期间又改过的留着
    setEdits((now) => (now === edits ? {} : now))
    notify('ok', '设置已保存')
  }
  const pathField = (id: 'dbPath' | 'pythonExe' | 'engineDir', label: string, hint: ReactNode, fromFolder: (f: string) => string) => (
    <div className="py-3">
      <label htmlFor={id} className="font-medium">{label}</label>
      <div className="mt-1.5 flex gap-2">
        <input id={id} value={draft[id]} spellCheck={false} onChange={(e) => patch(() => ({ [id]: e.target.value }))} className="field h-9 font-mono text-xs" />
        <Button icon={FolderSearch} className="h-9" onClick={() => void pick((f) => patch(() => ({ [id]: fromFolder(f) })))}>选择文件夹</Button>
      </div>
      <p className="mt-1.5 text-xs text-muted">{hint}</p>
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[720px] px-8 py-8">
          <h1 className="text-xl font-semibold">设置</h1>

          <Group title="外观">
            <div className="flex items-center justify-between py-3">
              <span className="font-medium">主题</span>
              <Segmented label="主题" value={config.theme} onChange={onTheme}
                options={[{ value: 'system', label: '跟随系统', icon: Laptop }, { value: 'light', label: '浅色', icon: Sun }, { value: 'dark', label: '深色', icon: Moon }]} />
            </div>
          </Group>

          <Group title="数据与 AI 环境">
            {pathField('dbPath', '语义索引数据库',
              <span className="inline-flex items-center gap-1.5">
                <Database size={12} className={cx(stats?.dbExists && 'text-ok')} aria-hidden />
                {!stats ? '尚未读取到状态' : stats.dbExists
                  ? `当前已连接：${fmt(stats.totalIndexed)} 个媒体，${fmt(stats.totalTags)} 个标签`
                  : '当前路径下没有找到数据库文件'}
              </span>,
              (f) => join(f, '语义索引.sqlite'))}
            {pathField('pythonExe', 'Python 解释器', '运行 AI 任务使用的 python.exe，选择它所在的文件夹即可。', (f) => join(f, 'python.exe'))}
            {pathField('engineDir', 'AI 引擎目录', '包含 media_tag_engine.py 的文件夹。', (f) => f)}
          </Group>

          <Group title="扫描目录范围">
            <div className="py-3">
              <p className="text-xs text-muted">媒体库、标签统计和向量打标只处理这些目录；留空表示整个索引。</p>
              <ul className="mt-2">
                {draft.roots.map((root) => (
                  <li key={root} className="flex h-9 items-center gap-2 border-b border-line">
                    <span title={root} className="min-w-0 flex-1 truncate font-mono text-xs">{root}</span>
                    <Button variant="ghost" icon={Trash2} aria-label={`从范围中移除 ${root}`} title="从范围中移除（不影响文件）" className="!h-7 !w-7"
                      onClick={() => patch((d) => ({ roots: d.roots.filter((r) => r !== root) }))} />
                  </li>
                ))}
              </ul>
              <Button icon={FolderPlus} className="mt-3"
                onClick={() => void pick((f) => patch((d) => (d.roots.some((r) => r.toLowerCase() === f.toLowerCase()) ? {} : { roots: [...d.roots, f] })))}>
                添加目录
              </Button>
            </div>
          </Group>

          {/* 两张卡片写入 AI 引擎目录下的配置文件，各自保存；换引擎目录后重新读取 */}
          <SearchApiCard {...searchApi} />
          <TagVocabEditor key={config.engineDir} />
        </div>
      </div>
      {dirty && (
        <div className="glass flex h-14 shrink-0 items-center justify-end gap-2 border-t border-line px-8">
          <span className="mr-auto text-sm text-muted">有未保存的改动</span>
          <Button onClick={() => setEdits({})}>放弃改动</Button>
          <Button variant="primary" disabled={saving} onClick={() => void save()}>保存设置</Button>
        </div>
      )}
    </div>
  )
}
