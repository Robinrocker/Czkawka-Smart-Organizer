import { FolderOpen } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { useFileActions } from '../hooks/useFileActions'
import { usePref } from '../hooks/usePref'
import { api } from '../lib/ipc'
import { cx } from '../lib/utils'
import type { AiTask } from '../types'
import { Button, Segmented } from './ui'

export type EnrollRequest = Pick<AiTask, 'actorRoot' | 'samplesPerActor' | 'femaleOnly'>

const SAMPLES = ['1', '2', '3', '4', '5'].map((value) => ({ value, label: value }))

/** 「演员极速建档」的选项：各项与上次选的目录都会记住。 */
export function EnrollOptions({ onRun }: { onRun(request: EnrollRequest): void }) {
  const { attempt } = useFileActions()
  const group = useId()
  const [source, setSource] = usePref<'folder' | 'library'>('enrollSource', 'folder')
  const [actorRoot, setActorRoot] = usePref('enrollRoot', '')
  const [samples, setSamples] = usePref('enrollSamples', 3)
  const [femaleOnly, setFemaleOnly] = usePref('enrollFemaleOnly', true)
  const [picking, setPicking] = useState(false)

  const pick = async () => {
    setPicking(true)
    await attempt('选择文件夹', async () => {
      const folder = await api.pickFolder()
      if (folder) setActorRoot(folder)
    })
    setPicking(false)
  }

  const option = (value: typeof source, title: ReactNode, hint: string) => (
    <label className={cx('flex items-start gap-2 rounded-lg px-2.5 py-2', source === value ? 'bg-accent/[0.12]' : 'hover:bg-hover')}>
      <input type="radio" name={group} checked={source === value} onChange={() => setSource(value)} className="mt-[3px] accent-accent" />
      <span className="min-w-0 flex-1">{title}<span className="block text-xs text-muted">{hint}</span></span>
    </label>
  )

  return (
    <>
      <p className="font-medium">给已知演员建立人脸样本</p>
      <p className="mt-0.5 text-xs text-muted">每位演员只识别几部代表作，之后扫描时会优先认出他们。不联网，已有足够样本的演员会跳过。</p>
      <fieldset className="mt-3">
        <legend className="sr-only">建档方式</legend>
        {option('folder', <>按演员分类目录建档<span className="ml-1.5 rounded bg-accent/[0.14] px-1.5 py-px text-2xs text-accent">推荐</span></>,
          '目录下每个一级子文件夹的名字就是演员名')}
        {source === 'folder' && (
          <button type="button" disabled={picking} onClick={() => void pick()} title={actorRoot || '选择演员分类目录'} aria-label={`演员分类目录：${actorRoot || '未选择'}`}
            className="mb-1 ml-[30px] mt-1.5 flex h-8 w-[calc(100%-40px)] items-center gap-2 rounded-lg border border-line bg-panel/80 px-2.5 text-left text-xs transition hover:bg-hover disabled:opacity-60">
            <FolderOpen size={14} strokeWidth={1.8} className="shrink-0 text-accent" aria-hidden />
            {/* 路径过长时省略开头，保留最能区分的末级目录 */}
            {actorRoot ? <span className="min-w-0 flex-1 truncate text-left [direction:rtl]"><bdi>{actorRoot}</bdi></span>
              : <span className="text-muted">选择演员分类目录</span>}
          </button>
        )}
        {option('library', '按媒体库已有演员建档', '从全库中演员字段只有一位演员的作品里抽样')}
      </fieldset>
      <div className="mt-3 border-t border-line pt-3">
        <div className="flex items-center justify-between gap-3">
          <span>每位演员抽样代表作数</span>
          <Segmented label="每位演员抽样代表作数" value={String(samples)} options={SAMPLES} onChange={(value) => setSamples(Number(value))} />
        </div>
        <label className="mt-2.5 flex items-start gap-2">
          <input type="checkbox" checked={femaleOnly} onChange={(e) => setFemaleOnly(e.target.checked)} className="mt-[3px] accent-accent" />
          <span>仅保留女性人脸<span className="block text-xs text-muted">跳过判定为男性的人脸，判断不出性别的保留</span></span>
        </label>
      </div>
      <Button variant="primary" className="mt-3 w-full" disabled={picking || (source === 'folder' && !actorRoot)}
        onClick={() => onRun({ ...(source === 'folder' && { actorRoot }), samplesPerActor: samples, femaleOnly })}>
        开始建档
      </Button>
    </>
  )
}
