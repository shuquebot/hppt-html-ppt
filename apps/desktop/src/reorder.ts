// Drag to reorder the deck grid with pointer events.
//
// HTML drag and drop is not used: the native window takes file drops for itself, and
// pointer events give full control over the lifted card. While dragging, the card
// follows the pointer as a floating ghost, its slot stays open where it would land,
// and the other cards slide out of the way (FLIP animation).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

/** Distance the pointer must travel before a press turns into a drag. */
const THRESHOLD = 5
const EDGE = 56
const MAX_SCROLL = 18

export interface Ghost {
  path: string
  x: number
  y: number
  width: number
  height: number
  /** Set when the ghost is flying back into its slot. */
  landing: boolean
}

interface Slot {
  left: number
  top: number
  width: number
  height: number
}

interface Session {
  path: string
  pointerId: number
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  width: number
  height: number
  started: boolean
  /** Slot rectangles in scroll-content coordinates, in grid order. */
  slots: Slot[]
  scrollTop0: number
  pointerX: number
  pointerY: number
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export function useReorder({
  order,
  enabled,
  onCommit,
  gridRef,
  scrollerRef,
}: {
  order: string[]
  enabled: boolean
  onCommit: (order: string[]) => void
  gridRef: React.RefObject<HTMLElement | null>
  scrollerRef: React.RefObject<HTMLElement | null>
}) {
  const [preview, setPreview] = useState<string[] | null>(null)
  const [ghost, setGhost] = useState<Ghost | null>(null)
  const session = useRef<Session | null>(null)
  const previewRef = useRef<string[] | null>(null)
  const suppressClick = useRef(false)
  const frame = useRef(0)

  const cards = useCallback(
    () => Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-path]') ?? []),
    [gridRef],
  )

  const updatePreview = useCallback((next: string[] | null) => {
    previewRef.current = next
    setPreview(next)
  }, [])

  /** Index of the slot under the pointer, or the nearest one. */
  const slotAt = useCallback(
    (s: Session) => {
      const scroller = scrollerRef.current
      const scroll = scroller ? scroller.scrollTop - s.scrollTop0 : 0
      const x = s.pointerX
      const y = s.pointerY + scroll
      let best = -1
      let bestDistance = Infinity
      s.slots.forEach((slot, i) => {
        const dx = x - (slot.left + slot.width / 2)
        const dy = y - (slot.top + slot.height / 2)
        const d = dx * dx + dy * dy * 1.5
        if (d < bestDistance) {
          bestDistance = d
          best = i
        }
      })
      return best
    },
    [scrollerRef],
  )

  const moveTo = useCallback(
    (s: Session) => {
      const current = previewRef.current
      if (!current) return
      const target = slotAt(s)
      const from = current.indexOf(s.path)
      if (target < 0 || target === from) return
      const next = current.filter((p) => p !== s.path)
      next.splice(target, 0, s.path)
      updatePreview(next)
    },
    [slotAt, updatePreview],
  )

  // Scrolls the shelf while the ghost is held near its top or bottom edge.
  const autoScroll = useCallback(() => {
    cancelAnimationFrame(frame.current)
    const tick = () => {
      const s = session.current
      const scroller = scrollerRef.current
      if (!s?.started || !scroller) return
      const box = scroller.getBoundingClientRect()
      let delta = 0
      if (s.pointerY < box.top + EDGE) delta = -MAX_SCROLL * Math.min(1, (box.top + EDGE - s.pointerY) / EDGE)
      else if (s.pointerY > box.bottom - EDGE) delta = MAX_SCROLL * Math.min(1, (s.pointerY - (box.bottom - EDGE)) / EDGE)
      if (delta) {
        scroller.scrollTop += delta
        moveTo(s)
      }
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }, [scrollerRef, moveTo])

  const finish = useCallback(
    (commit: boolean) => {
      const s = session.current
      session.current = null
      cancelAnimationFrame(frame.current)
      document.documentElement.classList.remove('reordering')
      if (!s?.started) return
      suppressClick.current = true
      setTimeout(() => (suppressClick.current = false), 0)
      const finalOrder = previewRef.current ?? order
      if (commit && finalOrder.join('\n') !== order.join('\n')) onCommit(finalOrder)
      // Fly the ghost into the slot it now occupies, then drop it.
      const el = cards().find((c) => c.dataset.path === s.path)
      const rect = el?.getBoundingClientRect()
      if (!rect || reducedMotion()) {
        setGhost(null)
        updatePreview(null)
        return
      }
      if (!commit) updatePreview(null)
      setGhost({ path: s.path, x: rect.left, y: rect.top, width: s.width, height: s.height, landing: true })
      setTimeout(() => {
        setGhost(null)
        updatePreview(null)
      }, 260)
    },
    [order, onCommit, cards, updatePreview],
  )

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const s = session.current
      if (!s || e.pointerId !== s.pointerId) return
      s.pointerX = e.clientX
      s.pointerY = e.clientY
      if (!s.started) {
        if (Math.hypot(e.clientX - s.startX, e.clientY - s.startY) < THRESHOLD) return
        s.started = true
        const scroller = scrollerRef.current
        const scrollTop = scroller?.scrollTop ?? 0
        s.scrollTop0 = scrollTop
        s.slots = cards().map((c) => {
          const r = c.getBoundingClientRect()
          return { left: r.left, top: r.top, width: r.width, height: r.height }
        })
        document.documentElement.classList.add('reordering')
        updatePreview(order)
        autoScroll()
      }
      setGhost({ path: s.path, x: e.clientX - s.offsetX, y: e.clientY - s.offsetY, width: s.width, height: s.height, landing: false })
      moveTo(s)
    }
    const onUp = (e: PointerEvent) => {
      if (session.current && e.pointerId === session.current.pointerId) finish(e.type === 'pointerup')
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && session.current?.started) {
        e.preventDefault()
        e.stopPropagation()
        finish(false)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [order, cards, moveTo, finish, autoScroll, scrollerRef, updatePreview])

  /** Pointer-down handler for a card. */
  const pressCard = useCallback(
    (path: string, e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0 || session.current) return
      if ((e.target as HTMLElement).closest('button, input, a')) return
      const rect = e.currentTarget.getBoundingClientRect()
      session.current = {
        path,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        width: rect.width,
        height: rect.height,
        started: false,
        slots: [],
        scrollTop0: 0,
        pointerX: e.clientX,
        pointerY: e.clientY,
      }
    },
    [enabled],
  )

  return {
    /** The order to render: the live preview while dragging, else the saved order. */
    order: preview ?? order,
    ghost,
    dragging: ghost && !ghost.landing ? ghost.path : null,
    /** The path whose slot is held open (dragging or landing). */
    held: ghost?.path ?? null,
    pressCard,
    /** True for the click that ends a drag, so it does not also select or open. */
    shouldIgnoreClick: () => suppressClick.current,
  }
}

/**
 * Animates grid items from where they were to where they are now whenever `key`
 * (the item order) changes. Items are found by their `data-path` attribute.
 * Positions are re-measured after every render, so window resizes never animate.
 */
export function useFlip(gridRef: React.RefObject<HTMLElement | null>, key: string) {
  const last = useRef(new Map<string, { left: number; top: number }>())
  const lastKey = useRef(key)
  useLayoutEffect(() => {
    const changed = lastKey.current !== key
    lastKey.current = key
    const grid = gridRef.current
    if (!grid) return
    const next = new Map<string, { left: number; top: number }>()
    const animate = changed && !reducedMotion()
    for (const el of grid.querySelectorAll<HTMLElement>('[data-path]')) {
      const path = el.dataset.path!
      const now = { left: el.offsetLeft, top: el.offsetTop }
      next.set(path, now)
      const before = last.current.get(path)
      if (!animate || !before || (before.left === now.left && before.top === now.top)) continue
      // Start from where the item is drawn right now, including any slide in progress.
      let carryX = 0
      let carryY = 0
      const running = el.getAnimations().filter((a) => a.id === 'flip')
      if (running.length) {
        const m = new DOMMatrixReadOnly(getComputedStyle(el).transform === 'none' ? undefined : getComputedStyle(el).transform)
        carryX = m.m41
        carryY = m.m42
        running.forEach((a) => a.cancel())
      }
      const dx = before.left - now.left + carryX
      const dy = before.top - now.top + carryY
      const animation = el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 320, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' },
      )
      animation.id = 'flip'
    }
    last.current = next
  })
  // Re-measure after the grid reflows on its own (window resize), so the next
  // reorder animates from where items really are.
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    const observer = new ResizeObserver(() => {
      const next = new Map<string, { left: number; top: number }>()
      for (const el of grid.querySelectorAll<HTMLElement>('[data-path]'))
        next.set(el.dataset.path!, { left: el.offsetLeft, top: el.offsetTop })
      last.current = next
    })
    observer.observe(grid)
    return () => observer.disconnect()
  }, [gridRef])
}
