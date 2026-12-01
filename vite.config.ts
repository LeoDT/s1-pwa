import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import pkg from './package.json' with { type: 'json' }

const root = import.meta.dirname

const USERSCRIPT_HEADER = [
  '// ==UserScript==',
  '// @name         S1 Reader',
  '// @namespace    https://github.com/leodt/s1-pwa',
  `// @version      ${pkg.version}`,
  '// @description  Stage1st 阅读器（支持跨设备同步阅读历史）',
  '// @match        https://stage1st.com/2b/*',
  '// @match        https://stage1st.com/2b',
  '// @run-at       document-end',
  '// @inject-into  content',
  '// @grant        GM.getValue',
  '// @grant        GM.setValue',
  '// @grant        GM.xmlHttpRequest',
  '// @connect      stage1st.com',
  '// @noframes',
  '// ==/UserScript==',
  '',
].join('\n')

function userscriptBanner(): Plugin {
  return {
    name: 's1-userscript-banner',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && output.fileName.endsWith('.user.js')) {
          output.code = `${USERSCRIPT_HEADER}\n${output.code}`
        }
      }
    },
  }
}

export default defineConfig(({ mode }) => ({
  publicDir: false,
  plugins: [react(), tailwindcss(), userscriptBanner()],
  define: {
    'process.env.NODE_ENV': JSON.stringify(mode === 'development' ? 'development' : 'production'),
  },
  resolve: {
    alias: {
      '@': path.resolve(root, 'src'),
      '@shared': path.resolve(root, 'shared'),
    },
  },
  server: {
    port: 5180,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(root, 'src/main.tsx'),
      name: 'S1Reader',
      formats: ['iife'],
      fileName: () => 's1-reader.user.js',
    },
  },
}))
