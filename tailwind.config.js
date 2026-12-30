const token = (name) => `rgb(var(--${name}) / <alpha-value>)`

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        canvas: token('canvas'),
        panel: token('panel'),
        raised: token('raised'),
        fg: token('fg'),
        muted: token('muted'),
        faint: token('faint'),
        accent: token('accent'),
        'on-accent': token('on-accent'),
        danger: token('danger'),
        ok: token('ok'),
        // 半透明描边与悬停底色，随主题切换
        line: 'var(--line)',
        hover: 'var(--hover)',
        'src-auto': token('src-auto'),
        'src-vlm': token('src-vlm'),
        'src-plot': token('src-plot'),
        'src-nfo': token('src-nfo'),
        'src-manual': token('src-manual'),
      },
      fontFamily: {
        sans: ['"Segoe UI Variable Text"', '"Segoe UI"', '-apple-system', 'BlinkMacSystemFont', '"PingFang SC"',
          '"Microsoft YaHei UI"', '"Microsoft YaHei"', '"Noto Sans SC"', '"Noto Sans CJK SC"', 'sans-serif'],
        mono: ['"Cascadia Mono"', '"SF Mono"', 'Consolas', 'monospace'],
      },
      fontSize: {
        '2xs': ['11px', '15px'],
        xs: ['12px', '17px'],
        sm: ['13px', '19px'],
        base: ['14px', '21px'],
      },
      boxShadow: {
        pop: 'var(--shadow-pop)',
        card: 'var(--shadow-card)',
      },
    },
  },
  plugins: [],
}
