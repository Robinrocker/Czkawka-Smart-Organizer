import { FolderInput, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

function Page({ icon: Icon, title, status, lead, children }: {
  icon: LucideIcon
  title: string
  status: string
  lead: string
  children: ReactNode
}) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[820px] px-8 py-10">
        <div className="flex items-center gap-3">
          <Icon size={24} strokeWidth={1.6} className="text-accent" aria-hidden />
          <h1 className="text-xl font-semibold">{title}</h1>
          <span className="rounded-full bg-accent/[0.14] px-2.5 py-0.5 text-xs text-accent">{status}</span>
        </div>
        <p className="mt-3 max-w-[60ch] text-base text-muted">{lead}</p>
        {children}
      </div>
    </div>
  )
}

const Plan = ({ rows }: { rows: Array<[string, string]> }) => (
  <dl className="mt-8 divide-y divide-line rounded-2xl border border-line bg-panel/70 px-5">
    {rows.map(([term, text]) => (
      <div key={term} className="grid grid-cols-[150px_1fr] gap-4 py-3.5">
        <dt className="font-medium">{term}</dt>
        <dd className="text-muted">{text}</dd>
      </div>
    ))}
  </dl>
)

export const IntakePage = () => (
  <Page icon={FolderInput} title="智能入库" status="待迁移"
    lead="入库分拣目前仍在 v1 桌面版中使用，v2 尚未接入，这里不会移动任何文件。">
    <Plan rows={[
      ['学习分类规律', '读取目标分类库的目录与命名习惯。'],
      ['给出去向建议', '为每个新文件推荐目录，并标明依据与置信度。'],
      ['确认后移动', '人工指定优先，确认之后才执行。'],
    ]} />
  </Page>
)
