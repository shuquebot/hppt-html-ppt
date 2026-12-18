import { useRef, type PointerEvent } from 'react'

export type SlideDrag = { x: number; y: number; step: number }

// Keep the sandbox inert. Drag a magnified fixed canvas, or rotate the bundled demo
// at normal size. A drag must never advance the show.
export function SlideSurface({ position, panAspect, onDrag, next, previous }: {
  position?: SlideDrag
  panAspect?: number
  onDrag: (value: SlideDrag) => void
  next: () => void
  previous: () => void
}) {
  const start = useRef<{ x: number; y: number; origin: SlideDrag } | null>(null)
  const moved = useRef(false)
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const first = start.current
    if (!first || !e.isPrimary || first.origin.step !== position?.step) return
    const dx = e.clientX - first.x
    const dy = e.clientY - first.y
    if (!moved.current && Math.hypot(dx, dy) < 5) return
    moved.current = true
    const width = Math.min(e.currentTarget.clientWidth, e.currentTarget.clientHeight * (panAspect ?? 16 / 9))
    const height = panAspect ? width / panAspect : width
    if (width) onDrag({ step: first.origin.step, x: first.origin.x + dx / width, y: first.origin.y + dy / height })
  }
  return (
    <div className={'show-catcher' + (position ? ' drag-surface' : '')}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return
        moved.current = false
        if (!position) return
        start.current = { x: e.clientX, y: e.clientY, origin: position }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={drag}
      onLostPointerCapture={() => { start.current = null }}
      onClick={() => { if (!moved.current) next() }}
      onContextMenu={(e) => { e.preventDefault(); previous() }}
    />
  )
}
