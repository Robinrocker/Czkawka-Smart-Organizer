import type { MediaItem } from '../types'
import { errorText, uniqueActors } from './utils'

/** 拆出目录、不含扩展名的文件名与扩展名（含点），规则与后端一致：以最后一个点为界。 */
export function splitPath(fullPath: string) {
  const cut = Math.max(fullPath.lastIndexOf('\\'), fullPath.lastIndexOf('/')) + 1
  const name = fullPath.slice(cut)
  const dot = name.lastIndexOf('.')
  const end = dot > 0 ? dot : name.length
  return { dir: fullPath.slice(0, cut), name, stem: name.slice(0, end), ext: name.slice(end) }
}

export const normalizeCode = (code: string) => code.trim().toUpperCase()

const ILLEGAL = /[\\/:*?"<>|]/g
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9¹²³])$/i

/** 新文件名的问题，没有问题时为空串；与后端的校验一致，多查一项长度。 */
export function stemProblem(stem: string, ext: string): string {
  if (!stem.trim()) return '文件名不能为空'
  const illegal = [...new Set(stem.match(ILLEGAL))]
  if (illegal.length) return `文件名不能包含 ${illegal.join(' ')}`
  if (/\p{Cc}/u.test(stem)) return '文件名不能包含换行、制表符等控制字符'
  if (stem !== stem.trim()) return '文件名开头和末尾不能有空格'
  if (stem.startsWith('.') || stem.endsWith('.')) return '文件名开头和末尾不能是点'
  if (stem.includes('..')) return '文件名不能包含连续的点'
  if (DEVICE.test(stem.split('.')[0].trimEnd())) return `「${stem.split('.')[0].trimEnd()}」是 Windows 保留名称`
  if (stem.length + ext.length > 255) return `文件名过长（${stem.length + ext.length} / 255 个字符）`
  return ''
}

/** 常见的番号写法；字母与数字之间必须有连字符，避免误伤 Movie2023、IMG_0001 这类名字 */
const COMMON_CODE = 'fc2[-_ ]?(?:ppv[-_ ]?)?\\d{5,8}|\\d{0,3}[a-z]{2,6}-\\d{3,5}|\\d{6}[-_]\\d{3}'
/** 同一番号的不同写法：ABC-123、abc123、ABC_123 */
const spelling = (code: string) => code.match(/[a-z]+|\d+/gi)?.join('[-_ .]*')

/** 把番号放到文件名开头；开头已有番号（新旧番号的任意写法，或常见格式）时替换掉，其余原样保留。 */
export function withCodePrefix(stem: string, code: string, oldCode: string): string {
  for (const pattern of [spelling(code), spelling(oldCode), COMMON_CODE]) {
    const found = pattern && stem.match(new RegExp(`^[\\s\\[【(（]*(?:${pattern})(?![a-z0-9])[\\]】)）]*`, 'i'))
    if (!found) continue
    const rest = stem.slice(found[0].length)
    return !rest || /^[-_. ]/.test(rest) ? code + rest : `${code} ${rest}`
  }
  return `${code} ${stem.trimStart()}`.trimEnd()
}

/** 「番号 演员」；人名里不能用于文件名的字符去掉。 */
export const codeWithActors = (code: string, actor: string) =>
  [code, uniqueActors(actor).join('、').replace(ILLEGAL, '')].filter(Boolean).join(' ')

/** 抽帧与改名的报错；后端不区分文件不在与磁盘没连接，这里把可能的原因说清楚。 */
export function fileProblem(err: unknown, { fileType }: Pick<MediaItem, 'fileType'>): string {
  const text = errorText(err)
  if (text.includes('请选择有效的媒体文件')) {
    return fileType === 'other' ? '只支持处理图片与视频文件' : '读不到这个文件：它可能已被移动或删除，或所在磁盘没有连接'
  }
  return /os error (5|32|33)\b/.test(text) ? `${text}。文件可能正被占用，请先关闭正在使用它的程序（如播放器）` : text
}
