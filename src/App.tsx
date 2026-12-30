import { TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { ShortcutsDialog } from './components/ShortcutsDialog'
import { Sidebar, type PageId } from './components/Sidebar'
import { ToastProvider, useToast } from './components/Toast'
import { Button, EmptyState } from './components/ui'
import { useAiTask } from './hooks/useAiTask'
import { useSearchApi } from './hooks/useSearchApi'
import { resolveTheme, useTheme } from './hooks/useTheme'
import { api } from './lib/ipc'
import { errorText, loadPref, overlayOpen, savePref } from './lib/utils'
import { DedupPage } from './pages/DedupPage'
import { FacesPage } from './pages/FacesPage'
import { IntakePage } from './pages/IntakePage'
import { LibraryPage } from './pages/LibraryPage'
import { SettingsPage } from './pages/SettingsPage'
import type { AppConfig, ThemeMode } from './types'

export default function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  )
}

function Shell() {
  const notify = useToast()
  const [config, setConfig] = useState<AppConfig>()
  const [loadError, setLoadError] = useState('')
  const [page, setPage] = useState<PageId>('library')
  const [collapsed, setCollapsed] = useState(() => loadPref('navCollapsed', window.innerWidth < 1200))
  // 人物页首次打开才读取数据，之后保持挂载
  const [facesOpened, setFacesOpened] = useState(false)
  // 查重页同样保持挂载：扫描结果与勾选在切换页面后仍在
  const [dedupOpened, setDedupOpened] = useState(false)
  // 入库方案、对话记录同样保持挂载
  const [intakeOpened, setIntakeOpened] = useState(false)
  // 设置页保持挂载：没保存的路径与词库改动切换页面后仍在
  const [settingsOpened, setSettingsOpened] = useState(false)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const [facesRevision, setFacesRevision] = useState(0)
  // 跨页跳转的目标，由目标页处理后清掉
  const [personToOpen, setPersonToOpen] = useState<string>()
  const [actorToShow, setActorToShow] = useState<string>()
  const [helpOpen, setHelpOpen] = useState(false)
  const ai = useAiTask()
  const searchApi = useSearchApi(config?.engineDir)
  useTheme(config?.theme)

  const loadConfig = useCallback(async () => {
    try {
      setLoadError('')
      setConfig(await api.getConfig())
    } catch (err) {
      setLoadError(errorText(err))
    }
  }, [])
  useEffect(() => void loadConfig(), [loadConfig])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 中文输入法下是全角问号
      if ((e.key !== '?' && e.key !== '？') || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || overlayOpen()) return
      if ((e.target as Element).closest?.('input, textarea, select')) return
      e.preventDefault()
      setHelpOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const saveConfig = async (next: AppConfig) => {
    try {
      setConfig(await api.saveConfig(next))
      return true
    } catch (err) {
      notify('error', `保存设置失败：${errorText(err)}`)
      return false
    }
  }

  const setTheme = async (theme: ThemeMode) => {
    if (!config) return
    setConfig({ ...config, theme })
    if (!(await saveConfig({ ...config, theme }))) setConfig(config)
  }

  if (!config) {
    return loadError ? (
      <EmptyState icon={TriangleAlert} title="读取配置失败" text={loadError}>
        <Button variant="primary" onClick={loadConfig}>重试</Button>
      </EmptyState>
    ) : null
  }

  const navigate = (next: PageId) => {
    setPage(next)
    if (next === 'faces') setFacesOpened(true)
    if (next === 'dedupe') setDedupOpened(true)
    if (next === 'intake') setIntakeOpened(true)
    if (next === 'settings') setSettingsOpened(true)
  }
  const openSettings = () => navigate('settings')
  const openPerson = (name: string) => {
    setPersonToOpen(name)
    navigate('faces')
  }
  const openActorInLibrary = (name: string) => {
    setActorToShow(name)
    navigate('library')
  }
  const reloadLibrary = () => setLibraryRevision((n) => n + 1)
  const reloadFaces = () => setFacesRevision((n) => n + 1)
  /** 入库、隔离与恢复会移动文件，媒体库与人物页里的路径都要重新读取 */
  const reloadMedia = () => {
    reloadLibrary()
    reloadFaces()
  }
  const taskKind = ai.running?.kind
  const busyPage = taskKind && (taskKind.startsWith('face_') ? 'faces' : taskKind.startsWith('dedup_') ? 'dedupe'
    : taskKind.startsWith('intake_') ? 'intake' : 'library')
  const dark = resolveTheme(config.theme) === 'dark'
  return (
    <div className="flex h-full">
      <Sidebar
        page={page}
        collapsed={collapsed}
        dark={dark}
        busyPage={busyPage}
        onNavigate={navigate}
        onToggleCollapsed={() => {
          setCollapsed(!collapsed)
          savePref('navCollapsed', !collapsed)
        }}
        onToggleTheme={() => void setTheme(dark ? 'light' : 'dark')}
        onShortcuts={() => setHelpOpen(true)}
      />
      <main className="relative min-w-0 flex-1">
        {/* 媒体库保持挂载：切换页面不丢筛选、选中与滚动位置 */}
        <div hidden={page !== 'library'} className="h-full">
          <LibraryPage config={config} ai={ai} searchApi={searchApi} revision={libraryRevision}
            active={page === 'library'} onSave={saveConfig} onOpenSettings={openSettings} onFacesChange={reloadFaces}
            actorToShow={actorToShow} onActorShown={() => setActorToShow(undefined)} onOpenPerson={openPerson} />
        </div>
        {facesOpened && (
          <div hidden={page !== 'faces'} className="h-full">
            {/* 人物编号只在同一个数据库里有意义，换库后从头开始 */}
            <FacesPage key={config.dbPath} config={config} ai={ai} searchApi={searchApi} revision={facesRevision} active={page === 'faces'} onSave={saveConfig}
              onOpenSettings={openSettings} onLibraryChange={reloadLibrary}
              personToOpen={personToOpen} onPersonOpened={() => setPersonToOpen(undefined)} onOpenActorInLibrary={openActorInLibrary} />
          </div>
        )}
        {dedupOpened && (
          <div hidden={page !== 'dedupe'} className="h-full">
            <DedupPage config={config} ai={ai} onSave={saveConfig} onLibraryChange={reloadMedia} />
          </div>
        )}
        {intakeOpened && (
          <div hidden={page !== 'intake'} className="h-full">
            {/* 会话保存在引擎目录，换目录后重新读取 */}
            <IntakePage key={config.engineDir} ai={ai} searchApi={searchApi} onOpenSettings={openSettings}
              onLibraryChange={reloadMedia} onOpenLibrary={() => navigate('library')} />
          </div>
        )}
        {settingsOpened && (
          <div hidden={page !== 'settings'} className="h-full">
            <SettingsPage config={config} searchApi={searchApi} active={page === 'settings'} onSave={saveConfig} onTheme={setTheme} />
          </div>
        )}
      </main>
      {helpOpen && <ShortcutsDialog onClose={() => setHelpOpen(false)} />}
    </div>
  )
}
