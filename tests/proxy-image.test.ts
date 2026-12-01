import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const mocks = vi.hoisted(() => ({
  dataSaver: false,
  openLightbox: vi.fn(),
  saveDimensions: vi.fn(),
  generation: 0,
}))
vi.mock('@/lib/imageDimensions', () => ({
  saveImageDimensions: mocks.saveDimensions,
  imageDimensionsGeneration: () => mocks.generation,
}))
vi.mock('@/lib/usePrefs', () => ({ usePrefs: () => ({ dataSaver: mocks.dataSaver }) }))
vi.mock('@/lib/lightbox', () => ({ openLightbox: mocks.openLightbox }))

import { ProxyImage } from '@/components/ProxyImage'
import { ImageDimensionsContext } from '@/lib/useImageDimensions'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('ProxyImage', () => {
  let host: HTMLDivElement
  let root: Root
  let intersect: (visible?: boolean) => void
  const fetchSpy = vi.fn()

  beforeEach(() => {
    mocks.dataSaver = false
    mocks.openLightbox.mockReset()
    mocks.saveDimensions.mockReset().mockResolvedValue(undefined)
    mocks.generation = 0
    fetchSpy.mockReset()
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: IntersectionObserverCallback) {
        intersect = (visible = true) =>
          this.callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
      observe() {}
      disconnect() {}
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  const render = async (src: string, inline = false, dimensions = new Map<string, { width: number; height: number }>()) => act(async () => {
    root.render(createElement(ImageDimensionsContext.Provider, { value: dimensions },
      createElement(ProxyImage, { src, alt: 'photo', inline })))
  })
  const loaded = async (width: number, height: number) => {
    const image = host.querySelector('img')!
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } })
    await act(async () => image.dispatchEvent(new Event('load')))
  }
  const visible = async () => act(async () => intersect())

  it('站内与外站图均由原生 img 直接加载、成功后打开灯箱', async () => {
    for (const url of ['https://stage1st.com/a.jpg', 'https://static.stage1st.com/b.jpg', 'https://p.sda1.dev/a.jpg']) {
      await render(url)
      await visible()
      const img = host.querySelector('img')!
      expect(img.src).toBe(url)
      expect(fetchSpy).not.toHaveBeenCalled()
      await loaded(300, 200)
      await act(async () => host.querySelector('[role="button"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      expect(mocks.openLightbox).toHaveBeenCalledWith(url, 'photo')
    }
  })

  it('加载失败显示重试与原图链接，点击重试重新挂 img', async () => {
    await render('https://images.example/fail.jpg')
    await visible()
    await act(async () => host.querySelector('img')!.dispatchEvent(new Event('error')))
    expect(host.textContent).toContain('图片加载失败')
    await act(async () => host.querySelector('button')!.click())
    expect(host.querySelector('img')?.src).toBe('https://images.example/fail.jpg')
  })

  it('省流量模式先占位，点击后才加载图片', async () => {
    mocks.dataSaver = true
    await render('https://images.example/saver.jpg')
    expect(host.querySelector('img')).toBeNull()
    await act(async () => host.querySelector('[role="button"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(host.querySelector('img')?.src).toBe('https://images.example/saver.jpg')
  })

  it('A→B→A 在 B 未加载时不会复活 A 的旧 ready 状态', async () => {
    mocks.dataSaver = true
    await render('https://stage1st.com/a.jpg')
    await act(async () => host.querySelector('[role="button"]')!.click())
    expect(host.querySelector('img')?.src).toBe('https://stage1st.com/a.jpg')

    await render('https://stage1st.com/b.jpg')
    await render('https://stage1st.com/a.jpg')
    expect(host.querySelector('img')).toBeNull()
    expect(host.textContent).toContain('图片 · 点击加载')
  })

  it('已知尺寸在等待、加载、失败、重试和成功时保持占位，且不额外叠加骨架高度', async () => {
    const src = 'https://images.example/known.jpg'
    await render(src, false, new Map([[src, { width: 600, height: 400 }]]))
    const container = host.firstElementChild as HTMLElement
    const checkReservation = () => {
      expect(container.style.width).toBe('600px')
      expect(container.style.aspectRatio).toBe('600 / 400')
      expect(host.querySelector('.animate-pulse')?.classList.contains('min-h-[120px]')).not.toBe(true)
    }
    checkReservation()
    await visible()
    checkReservation()
    expect(host.querySelector('img')?.getAttribute('width')).toBe('600')
    expect(host.querySelector('img')?.getAttribute('height')).toBe('400')
    await act(async () => host.querySelector('img')!.dispatchEvent(new Event('error')))
    checkReservation()
    expect(host.textContent).toContain('图片加载失败')
    await act(async () => host.querySelector('button')!.click())
    checkReservation()
    await loaded(600, 400)
    checkReservation()
    expect(host.querySelector('.animate-pulse')).toBeNull()
    expect(mocks.saveDimensions).toHaveBeenCalledWith(src, { width: 600, height: 400 }, 0)
  })

  it('已知尺寸的省流量占位保持比例，点击前不加载图片', async () => {
    mocks.dataSaver = true
    const src = 'https://images.example/saver-known.jpg'
    await render(src, false, new Map([[src, { width: 200, height: 100 }]]))
    expect((host.firstElementChild as HTMLElement).style.aspectRatio).toBe('200 / 100')
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('[role="button"]')?.classList.contains('min-h-[64px]')).toBe(false)
    await act(async () => host.querySelector('[role="button"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await loaded(200, 100)
    expect((host.firstElementChild as HTMLElement).style.width).toBe('200px')
    expect(host.querySelector('img')?.classList.contains('max-w-full')).toBe(true)
  })

  it('清空之前开始加载的图片保留旧 generation，不恢复已清空的记录', async () => {
    await render('https://images.example/pending.jpg')
    await visible()
    mocks.generation += 1
    await loaded(100, 50)
    expect(mocks.saveDimensions).toHaveBeenCalledWith('https://images.example/pending.jpg', { width: 100, height: 50 }, 0)
  })

  it('行内表情保持 24px，不保存正文尺寸也不开启灯箱', async () => {
    await render('https://images.example/smile.gif', true)
    await visible()
    await loaded(100, 100)
    expect(host.querySelector('img')?.getAttribute('width')).toBe('24')
    expect(host.querySelector('img')?.getAttribute('height')).toBe('24')
    expect(host.querySelector('[role="button"]')).toBeNull()
    expect(mocks.saveDimensions).not.toHaveBeenCalled()
  })
})
