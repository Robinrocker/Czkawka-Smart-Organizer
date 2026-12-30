import { Button, Modal } from './ui'

/** 每行：按键（多个为任一）与作用。改动快捷键时同步更新这里。 */
const GROUPS: Array<{ title: string; rows: Array<[keys: string[], text: string]> }> = [
  { title: '通用', rows: [
    [['Ctrl F'], '搜索（媒体库、人物、入库）'],
    [['Esc'], '关闭浮层或取消选中'],
    [['?'], '打开这张速查卡'],
  ] },
  { title: '快速预览', rows: [
    [['←', '→'], '上一个 / 下一个'],
    [['Enter'], '打开或播放'],
    [['空格', 'Esc'], '关闭预览'],
    [['滚轮'], '缩放图片'],
  ] },
  { title: '媒体与剧情库', rows: [
    [['↑', '↓', '←', '→'], '移动，按住 Shift 连选'],
    [['空格'], '快速预览'],
    [['Enter'], '打开文件'],
    [['Ctrl A'], '全选已加载的文件'],
  ] },
  { title: '人物人脸（关联媒体与搜图结果）', rows: [
    [['↑', '↓', '←', '→'], '移动'],
    [['空格'], '快速预览'],
    [['Enter'], '打开文件'],
  ] },
  { title: '安全查重', rows: [
    [['↑', '↓'], '切换组，PgUp / PgDn 翻页'],
    [['空格'], '勾选本组'],
    [['1', '…', '9'], '设为保留原件'],
    [['C'], '图片像素对比'],
  ] },
  { title: '智能入库', rows: [
    [['↑', '↓'], '切换高亮行'],
    [['空格'], '快速预览'],
    [['Enter'], '打开文件，文件夹与文档为定位'],
    [['Shift 单击'], '连选条目'],
  ] },
]

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal wide title="快捷键速查" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>知道了</Button>}>
      <div className="grid max-h-[calc(100vh-200px)] grid-cols-2 gap-x-7 gap-y-4 overflow-y-auto">
        {GROUPS.map(({ title, rows }) => (
          <section key={title}>
            <h3 className="mb-1 text-xs font-medium text-muted">{title}</h3>
            <dl>
              {rows.map(([keys, text]) => (
                <div key={text} className="flex min-h-[26px] flex-row-reverse items-center justify-between gap-3 text-xs">
                  <dt className="flex shrink-0 gap-1">
                    {keys.map((key) => key === '…' ? <span key={key} className="text-faint">…</span>
                      : <kbd key={key} className="rounded border border-line bg-hover px-1.5 py-px font-sans text-2xs">{key}</kbd>)}
                  </dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  )
}
