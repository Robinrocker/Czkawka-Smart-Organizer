import type { AiTask } from '../types'

/** 顶栏「字幕」里选定的方式，详情栏的单部生成同样遵循 */
export interface SubtitlePrefs {
  web: boolean
  whisper: boolean
  translate: boolean
}

export const SUBTITLE_PREFS: SubtitlePrefs = { web: true, whisper: true, translate: true }

export type SubtitleOptions = Required<Pick<AiTask, 'allowWeb' | 'localWhisper' | 'translateZh'>>

export const NO_SUBTITLE_SOURCE = '请至少开启「联网搜字幕」或「本地 Whisper」其中一种方式'

/** 换算成任务参数；没有配置搜索 Key 时不联网。两种方式都不可用时为 null，后端也会拒绝。 */
export function subtitleOptions({ web, whisper, translate }: SubtitlePrefs, webReady: boolean): SubtitleOptions | null {
  const allowWeb = web && webReady
  return allowWeb || whisper ? { allowWeb, localWhisper: whisper, translateZh: whisper && translate } : null
}
