import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => {
  let syncing = false
  const listeners = new Set<() => void>()
  return {
    isHistorySyncing: () => syncing,
    subscribeHistorySyncActivity: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (value: boolean) => {
      syncing = value
      for (const listener of listeners) listener()
    },
  }
})
vi.mock('@/lib/progressEvents', () => ({
  isHistorySyncing: store.isHistorySyncing,
  subscribeHistorySyncActivity: store.subscribeHistorySyncActivity,
}))
import { useHistorySyncing } from '@/features/progress/useHistorySyncing'

function Harness() {
  return createElement('span', null, useHistorySyncing() ? 'syncing' : 'idle')
}

describe('history sync indicator', () => {
  let root: Root | undefined
  let container: HTMLDivElement | undefined

  beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
  beforeEach(() => {
    vi.useFakeTimers()
    store.set(false)
    container = document.createElement('div')
    root = createRoot(container)
    act(() => root?.render(createElement(Harness)))
  })
  afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    container?.remove()
    container = undefined
    vi.useRealTimers()
  })

  const sync = (value: boolean) => act(() => store.set(value))
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

  it('keeps a quick sync invisible', () => {
    sync(true)
    advance(499)
    expect(container?.textContent).toBe('idle')
    sync(false)
    advance(1000)
    expect(container?.textContent).toBe('idle')
  })

  it('shows a stuck sync after half a second', () => {
    sync(true)
    advance(499)
    expect(container?.textContent).toBe('idle')
    advance(1)
    expect(container?.textContent).toBe('syncing')
    sync(false)
    expect(container?.textContent).toBe('syncing')
  })

  it('holds the indicator long enough to avoid a flash', () => {
    sync(true)
    advance(600)
    sync(false)
    advance(299)
    expect(container?.textContent).toBe('syncing')
    advance(1)
    expect(container?.textContent).toBe('idle')
  })

  it('restarts the delay when a sync ends before the threshold', () => {
    sync(true)
    advance(450)
    sync(false)
    sync(true)
    advance(499)
    expect(container?.textContent).toBe('idle')
    advance(1)
    expect(container?.textContent).toBe('syncing')
  })
})
