import {
  CircleQuestionMark, Clapperboard, Copy, FolderInput, Moon, PanelLeftClose, PanelLeftOpen, ScanFace, Settings, Sun, type LucideIcon,
} from 'lucide-react'
import { isTauri } from '../lib/ipc'
import { cx } from '../lib/utils'

export type PageId = 'library' | 'faces' | 'dedupe' | 'intake' | 'settings'

const PAGES: Array<{ id: PageId; label: string; icon: LucideIcon; soon?: boolean }> = [
  { id: 'library', label: '媒体与剧情库', icon: Clapperboard },
  { id: 'faces', label: '人物人脸', icon: ScanFace },
  { id: 'dedupe', label: '安全查重', icon: Copy },
  { id: 'intake', label: '智能入库', icon: FolderInput },
]

interface SidebarProps {
  page: PageId
  collapsed: boolean
  dark: boolean
  /** 正在运行的 AI 任务属于哪个页面 */
  busyPage?: PageId
  onNavigate(page: PageId): void
  onToggleCollapsed(): void
  onToggleTheme(): void
  onShortcuts(): void
}

export function Sidebar({ page, collapsed, dark, busyPage, onNavigate, onToggleCollapsed, onToggleTheme, onShortcuts }: SidebarProps) {
  const row = (label: string, Icon: LucideIcon, onClick: () => void, opts: { active?: boolean; soon?: boolean; busy?: boolean; hint?: string } = {}) => (
    <button
      key={label}
      type="button"
      title={opts.hint ?? (collapsed ? label : undefined)}
      aria-label={label}
      aria-current={opts.active ? 'page' : undefined}
      onClick={onClick}
      className={cx(
        'relative flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors',
        opts.active ? 'bg-accent/[0.14] font-medium text-accent' : 'text-muted hover:bg-hover hover:text-fg',
      )}
    >
      <Icon size={17} strokeWidth={1.8} className="shrink-0" aria-hidden />
      {!collapsed && <span className="truncate">{label}</span>}
      {!collapsed && opts.soon && <span className="ml-auto text-2xs text-faint">规划中</span>}
      {opts.busy && (
        <span className={cx('h-1.5 w-1.5 animate-pulse rounded-full bg-accent', collapsed ? 'absolute right-1.5 top-1.5' : 'ml-auto')} />
      )}
    </button>
  )

  return (
    <nav
      aria-label="主导航"
      className={cx('glass flex shrink-0 flex-col border-r border-line p-2 transition-[width] duration-200', collapsed ? 'w-[54px]' : 'w-[188px]')}
    >
      <div className="mb-3 flex h-10 items-center gap-2.5 px-1.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent text-sm font-bold text-on-accent">C</span>
        {!collapsed && (
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-semibold">Czkawka</span>
            <span className="block truncate text-2xs text-faint">Smart Organizer</span>
          </span>
        )}
      </div>
      <div className="flex flex-col gap-0.5">
        {PAGES.map((p) =>
          row(p.label, p.icon, () => onNavigate(p.id), { active: page === p.id, soon: p.soon, busy: p.id === busyPage }),
        )}
      </div>
      <div className="mt-auto flex flex-col gap-0.5">
        {!isTauri && !collapsed && <p className="px-2.5 pb-1.5 text-2xs text-faint">浏览器预览 · 演示数据</p>}
        {row(dark ? '切换到浅色' : '切换到深色', dark ? Sun : Moon, onToggleTheme)}
        {row('快捷键速查', CircleQuestionMark, onShortcuts, { hint: '快捷键速查（?）' })}
        {row('设置', Settings, () => onNavigate('settings'), { active: page === 'settings' })}
        {row(collapsed ? '展开导航' : '收起导航', collapsed ? PanelLeftOpen : PanelLeftClose, onToggleCollapsed)}
      </div>
    </nav>
  )
}
