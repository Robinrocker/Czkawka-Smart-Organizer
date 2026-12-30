// 演示用的高清预览：把场景插画按文件比例放大，或拼成九宫格。
import type { MediaItem } from '../types'
import { fmtMoment } from './utils'

type Sized = Pick<MediaItem, 'name' | 'width' | 'height' | 'duration'>
/** 按给定的位置与尺寸画出场景 */
type Paint = (attrs: string) => string

const encode = (width: number, height: number, body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, sans-serif">${body}</svg>`)}`
const place = (x: number, y: number, width: number, height: number) =>
  `x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice"`
const escape = (text: string) => text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)

/** 按文件比例缩到长边 edge 以内。 */
export function photoSize({ width, height }: Sized, edge: number): [number, number] {
  const [w, h] = width && height ? [width, height] : [1920, 1280]
  const by = edge / Math.max(w, h)
  return [Math.round(w * by), Math.round(h * by)]
}

/** detail 为 true 时加上只有高清图里才看得清的小字与细线，用来检查缩放。 */
export function drawPhoto(item: Sized, edge: number, paint: Paint, detail = false): string {
  const [w, h] = photoSize(item, edge)
  const lines = Array.from({ length: 24 }, (_, i) => `<path d="M${w - 200 + i * 6} ${h - 84} v${i % 4 ? 18 : 30}"/>`).join('')
  const note = `<rect x="${w - 460}" y="${h - 100}" width="430" height="70" rx="10" fill="#000" opacity=".45"/>
    <g stroke="#fff" stroke-width="1">${lines}</g>
    <text x="${w - 444}" y="${h - 62}" font-size="22" fill="#fff">高清预览 ${w}×${h}</text>
    <text x="${w - 444}" y="${h - 42}" font-size="11" fill="#fff">${escape(item.name)}</text>`
  return encode(w, h, paint(place(0, 0, w, h)) + (detail ? note : ''))
}

/** 某一时刻的单帧画面，标出时间与番号，用来检查跳转是否对得上。 */
export function drawFrame(item: Sized & Partial<Pick<MediaItem, 'code'>>, seconds: number, paint: Paint) {
  const [width, height] = photoSize(item, 1280)
  const intro = seconds < (item.duration ?? 60) * 0.06
  const text = `<rect x="24" y="24" width="250" height="64" rx="10" fill="#000" opacity=".6"/>
    <text x="42" y="69" font-size="38" font-weight="600" fill="#fff">${fmtMoment(seconds)}</text>
    <text x="${width / 2}" y="${height / 2}" font-size="56" font-weight="700" text-anchor="middle" fill="#fff" stroke="#000" stroke-width="2" paint-order="stroke">${intro ? `片头 ${escape(item.code || '无番号')}` : '正片画面'}</text>
    <text x="${width - 28}" y="${height - 28}" font-size="24" text-anchor="end" fill="#fff" opacity=".8">演示水印 ${escape(item.code || 'DEMO')}</text>`
  return { width, height, dataUrl: encode(width, height, paint(place(0, 0, width, height)) + text) }
}

/** 3×3 关键帧拼图，每格标出序号与时间点。 */
export function drawContactSheet(item: Sized, paint: (at: number, attrs: string) => string) {
  const gap = 8
  const [w, h] = photoSize(item, 640)
  const width = w * 3 + gap * 4
  const height = h * 3 + gap * 4
  const cells = Array.from({ length: 9 }, (_, at) => {
    const x = gap + (at % 3) * (w + gap)
    const y = gap + Math.floor(at / 3) * (h + gap)
    const label = `${at + 1} · ${fmtMoment(((item.duration ?? 60) * (at + 0.5)) / 9)}`
    return `${paint(at, place(x, y, w, h))}<rect x="${x + 12}" y="${y + h - 50}" width="${label.length * 15 + 22}" height="38" rx="8" fill="#000" opacity=".6"/>
      <text x="${x + 24}" y="${y + h - 23}" font-size="25" font-weight="600" fill="#fff">${label}</text>`
  }).join('')
  return { width, height, dataUrl: encode(width, height, `<rect width="${width}" height="${height}" fill="#101216"/>${cells}`) }
}
