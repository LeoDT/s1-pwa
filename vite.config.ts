import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { transformSync } from 'esbuild'
import path from 'node:path'
import pkg from './package.json' with { type: 'json' }

const root = import.meta.dirname

function formatBuildTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('')
}

function normalizeBaseUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim().replace(/\/+$/, '') ?? ''
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`USERSCRIPT_BASE_URL 格式无效：${trimmed}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`USERSCRIPT_BASE_URL 必须是 http:// 或 https://：${trimmed}`)
  }
  return trimmed
}

function buildUserscriptHeader(version: string, baseUrl: string | null): string {
  const lines = [
    '// ==UserScript==',
    '// @name         S1 Reader',
    '// @namespace    https://github.com/leodt/s1-pwa',
    `// @version      ${version}`,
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
  ]
  if (baseUrl) {
    lines.push(`// @updateURL    ${baseUrl}/s1-reader.meta.js`)
    lines.push(`// @downloadURL  ${baseUrl}/s1-reader.user.js`)
  }
  lines.push('// ==/UserScript==', '')
  return lines.join('\n')
}

function userscriptBanner(header: string, emitMeta: boolean): Plugin {
  return {
    name: 's1-userscript-banner',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && output.fileName.endsWith('.user.js')) {
          // 用 esbuild 压缩并转纯 ASCII，避免 Vite 8 OXC 把字符串改成反引号模板字面量
          // 进而产生大量 $` / $& 序列（会破坏部分脚本管理器的模板/replace 注入包装）。
          const minified = transformSync(output.code, {
            minify: true,
            charset: 'ascii',
            target: 'es2022',
          }).code
          const safeCode = minified
            .replace(/"\\\\\$&"/g, '"\\\\\\x24&"')
            .replace(/"\$&\//g, '"\\x24&/')
            .replace(/\$&&/g, '$ &&')

          output.code = [
            header,
            ';try {',
            safeCode,
            '} catch (err) {',
            '  try {',
            '    var b = document.createElement("pre");',
            '    b.style.cssText = "position:fixed;inset:12px 12px auto 12px;z-index:2147483647;max-height:70vh;overflow:auto;padding:12px;border-radius:10px;background:#9c2c2f;color:#fff;font:12px/1.4 monospace;white-space:pre-wrap;word-break:break-all";',
            '    b.textContent = "[S1 Reader Init Error]\\n" + (err && err.stack ? err.stack : String(err));',
            '    (document.body || document.documentElement).appendChild(b);',
            '  } catch (_) {}',
            '}',
            '',
          ].join('\n')
        }
      }
      if (emitMeta) {
        this.emitFile({
          type: 'asset',
          fileName: 's1-reader.meta.js',
          source: header,
        })
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, '')
  const baseUrl = normalizeBaseUrl(env.USERSCRIPT_BASE_URL)
  const autoVersion = env.USERSCRIPT_AUTO_VERSION === '1' || env.USERSCRIPT_AUTO_VERSION === 'true'
  const version = autoVersion ? `${pkg.version}.${formatBuildTimestamp()}` : pkg.version
  const header = buildUserscriptHeader(version, baseUrl)

  return {
    publicDir: false,
    plugins: [react(), tailwindcss(), userscriptBanner(header, baseUrl !== null)],
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode === 'development' ? 'development' : 'production'),
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(version),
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
      minify: false,
      sourcemap: false,
      cssCodeSplit: false,
      lib: {
        entry: path.resolve(root, 'src/main.tsx'),
        name: 'S1Reader',
        formats: ['iife'],
        fileName: () => 's1-reader.user.js',
      },
    },
  }
})
