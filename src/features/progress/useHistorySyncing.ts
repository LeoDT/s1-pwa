import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { isHistorySyncing, subscribeHistorySyncActivity } from '@/lib/progressEvents'

/** 只有明显卡住的同步才值得提示，快完成的同步不显示。 */
const SHOW_DELAY_MS = 500
/** 已经显示的指示至少停留一会儿，避免同步刚好在阈值之后结束时闪一下。 */
const MIN_VISIBLE_MS = 400

export function useHistorySyncing(): boolean {
  const syncing = useSyncExternalStore(subscribeHistorySyncActivity, isHistorySyncing, () => false)
  const [visible, setVisible] = useState(false)
  const visibleRef = useRef(false)
  const shownAtRef = useRef(0)

  useEffect(() => {
    if (syncing) {
      if (visibleRef.current) return
      const timer = window.setTimeout(() => {
        visibleRef.current = true
        shownAtRef.current = Date.now()
        setVisible(true)
      }, SHOW_DELAY_MS)
      return () => window.clearTimeout(timer)
    }

    const hold = visibleRef.current ? shownAtRef.current + MIN_VISIBLE_MS - Date.now() : 0
    if (hold <= 0) {
      visibleRef.current = false
      setVisible(false)
      return
    }
    const timer = window.setTimeout(() => {
      visibleRef.current = false
      setVisible(false)
    }, hold)
    return () => window.clearTimeout(timer)
  }, [syncing])

  return visible
}
