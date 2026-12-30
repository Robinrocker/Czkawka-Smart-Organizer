// 演示用人脸头像：程序绘制的插画，不对应任何真人。

interface Look {
  skin: string
  hair: string
  top: string
  style: 'long' | 'bob' | 'short' | 'bun' | 'curly' | 'side'
  glasses?: boolean
  beard?: boolean
}

const PEOPLE: Look[] = [
  { skin: '#f3cdb0', hair: '#2b1d1a', top: '#c9605a', style: 'long' },
  { skin: '#efc3a0', hair: '#5a3524', top: '#3f6f8f', style: 'bob' },
  { skin: '#e2ad86', hair: '#1c1b20', top: '#39424f', style: 'short', glasses: true },
  { skin: '#f6d5bd', hair: '#3a2620', top: '#7fa08a', style: 'bun' },
  { skin: '#d79c74', hair: '#22191a', top: '#d9a441', style: 'curly' },
  { skin: '#e9b892', hair: '#40302a', top: '#5c5f86', style: 'side', beard: true },
  { skin: '#f0c7a8', hair: '#8a5a34', top: '#b98aa6', style: 'long', glasses: true },
  { skin: '#b97c56', hair: '#15130f', top: '#e8e2d6', style: 'short' },
  { skin: '#f4d0b5', hair: '#6d6a70', top: '#54706a', style: 'side', glasses: true },
  { skin: '#eab994', hair: '#a3522f', top: '#2f4858', style: 'curly' },
  { skin: '#f2caaa', hair: '#1f2430', top: '#a8b8c8', style: 'bob' },
  { skin: '#dca67e', hair: '#2a1f1b', top: '#8c3f46', style: 'bun', glasses: true },
]

/** 可画的人物数量 */
export const LOOKS = PEOPLE.length

const BACKDROPS = [['#dfe7ef', '#a9bccd'], ['#f3dcc4', '#d49f7c'], ['#cfe0d2', '#7f9f8b'], ['#3c4763', '#171d30'], ['#f1d3d0', '#c78f97'], ['#e6e0d4', '#b3a78f']]

/** 头发分两层：后层在脸后面，前层是刘海。 */
const HAIR: Record<Look['style'], [string, string]> = {
  long: ['M38 74 C36 26 124 26 122 74 L128 142 Q104 152 80 150 Q56 152 32 142 Z', 'M46 74 C46 42 66 34 82 36 C104 36 116 52 114 76 C104 66 94 58 86 48 C78 60 62 66 46 74 Z'],
  bob: ['M38 76 C34 26 126 26 122 76 L122 106 Q120 118 106 116 L54 116 Q40 118 38 106 Z', 'M46 74 C44 38 116 38 114 74 C100 62 60 62 46 74 Z'],
  short: ['M44 76 C38 30 122 30 116 76 L112 84 L48 84 Z', 'M46 70 C42 34 118 32 114 70 C108 56 98 52 84 54 C70 56 54 52 46 70 Z'],
  bun: ['M42 78 C38 32 122 32 118 78 L112 92 L48 92 Z M62 30 a18 16 0 1 0 36 0 a18 16 0 1 0 -36 0', 'M46 74 C46 42 114 42 114 74 C106 58 94 50 80 50 C66 50 54 58 46 74 Z'],
  curly: ['M34 78 a17 17 0 0 1 8 -28 a20 20 0 0 1 30 -18 a20 20 0 0 1 32 6 a18 18 0 0 1 16 24 a16 16 0 0 1 -2 30 L112 98 L48 98 a16 16 0 0 1 -14 -20 Z', 'M46 72 a11 11 0 0 1 14 -16 a13 13 0 0 1 22 -6 a13 13 0 0 1 22 6 a11 11 0 0 1 10 16 C104 64 58 64 46 72 Z'],
  side: ['M42 76 C36 28 124 28 118 76 L112 86 L48 86 Z', 'M46 72 C44 36 108 26 115 72 C108 60 98 54 92 48 C80 60 60 60 46 72 Z'],
}

/** 同一个人的不同照片：背景、光线、角度与表情随 shot 变化。 */
export function drawPortrait(look: number, shot: number): string {
  const { skin, hair, top, style, glasses, beard } = PEOPLE[look]
  const vary = (salt: number) => (Math.imul(shot * 31 + look * 7 + salt * 101, 2654435761) >>> 0) / 4294967296
  const [light, deep] = BACKDROPS[Math.floor(vary(1) * BACKDROPS.length)]
  const [back, front] = HAIR[style]
  const tilt = (vary(2) - 0.5) * 12
  const dx = (vary(3) - 0.5) * 12
  const scale = 1.02 + vary(4) * 0.14
  const smile = 3 + vary(5) * 6
  const turn = (vary(6) - 0.5) * 5
  const eye = (x: number) => `<ellipse cx="${x + turn}" cy="80" rx="3.6" ry="${3.6 + vary(7)}" fill="#2a2020"/><circle cx="${x + turn + 1.2}" cy="78.6" r="1.1" fill="#fff"/>
    <path d="M${x + turn - 8} 70 q8 -4.5 16 0" stroke="${hair}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
  const shade = 'rgb(120 50 30 / .2)'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
    <defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${light}"/><stop offset="1" stop-color="${deep}"/></linearGradient>
    <linearGradient id="l" x1="${vary(8) < 0.5 ? 0 : 1}" y1="0" x2="${vary(8) < 0.5 ? 1 : 0}" y2=".6"><stop stop-color="#fff" stop-opacity=".22"/><stop offset="1" stop-color="#200" stop-opacity="${0.06 + vary(9) * 0.16}"/></linearGradient></defs>
    <rect width="160" height="160" fill="url(#b)"/>
    <circle cx="${vary(10) * 160}" cy="${vary(11) * 70}" r="${18 + vary(12) * 26}" fill="#fff" opacity=".13"/>
    <g transform="translate(${80 + dx} 88) scale(${scale}) rotate(${tilt}) translate(-80 -88)">
      <path d="${back}" fill="${hair}"/>
      <path d="M22 172 Q26 134 64 128 L96 128 Q134 134 138 172 Z" fill="${top}"/>
      <path d="M67 106 h26 v22 q-13 12 -26 0 Z" fill="${skin}"/><path d="M67 112 q13 12 26 0 v6 q-13 11 -26 0 Z" fill="${shade}"/>
      <ellipse cx="46" cy="84" rx="5" ry="8" fill="${skin}"/><ellipse cx="114" cy="84" rx="5" ry="8" fill="${skin}"/>
      <path d="M47 74 C47 44 113 44 113 74 C113 102 98 120 80 120 C62 120 47 102 47 74 Z" fill="${skin}"/>
      ${beard ? `<path d="M50 90 C52 110 66 121 80 121 C94 121 108 110 110 90 C104 100 94 98 80 98 C66 98 56 100 50 90 Z" fill="${hair}" opacity=".5"/>` : ''}
      <ellipse cx="${59 + turn}" cy="93" rx="6" ry="3.6" fill="#e0705f" opacity=".22"/><ellipse cx="${101 + turn}" cy="93" rx="6" ry="3.6" fill="#e0705f" opacity=".22"/>
      ${eye(66)}${eye(94)}
      <path d="M${80 + turn} 82 q${turn > 0 ? 4 : -4} 9 0 10" stroke="${shade}" stroke-width="2.2" fill="none" stroke-linecap="round"/>
      <path d="M${71 + turn} 102 q9 ${smile} 18 0" stroke="#a8453f" stroke-width="2.8" fill="none" stroke-linecap="round"/>
      ${glasses ? `<g transform="translate(${turn} 0)" fill="rgb(255 255 255 / .12)" stroke="#2d2a2e" stroke-width="2"><circle cx="66" cy="80" r="10.5"/><circle cx="94" cy="80" r="10.5"/><path d="M76.500 79 q3.500 -2.500 7 0"/></g>` : ''}
      <path d="${front}" fill="${hair}"/>
    </g>
    <rect width="160" height="160" fill="url(#l)"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
