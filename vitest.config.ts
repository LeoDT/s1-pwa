import { defineConfig } from 'vitest/config'
import path from 'node:path'

const root = import.meta.dirname

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(root, 'src'),
      '@shared': path.resolve(root, 'shared'),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    // 图片尺寸 LRU 测试要写入 5000 条 fake-indexeddb 记录；
    // 默认 5s 在并行跑全量测试时会偶发超时。
    testTimeout: 15_000,
  },
})
