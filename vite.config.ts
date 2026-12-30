import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const host = process.env.TAURI_DEV_HOST

export default defineConfig({
  plugins: [react()],
  // 保留终端里的 Rust 报错
  clearScreen: false,
  server: {
    // 与 src-tauri/tauri.conf.json 的 devUrl 一致
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    outDir: 'dist',
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
})
