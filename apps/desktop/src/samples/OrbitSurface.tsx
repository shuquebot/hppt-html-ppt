import { useRef, type PointerEvent } from 'react'

export type OrbitDrag = { x: number; y: number; step: number }

// Keep the sandbox inert. Only the bundled demo receives normalized displacement,
// never raw mouse events, keyboard focus or any input from the rest of the UI.
export function OrbitSurface({ position, onDrag, next, previous }: {
  position?: OrbitDrag
  onDrag: (value: OrbitDrag) => void
  next: () => void
  previous: () => void
}) {
  const start = useRef<{ x: number; y: number; origin: OrbitDrag } | null>(null)
  const moved = useRef(false)
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const first = start.current
    if (!first || !e.isPrimary || first.origin.step !== position?.step) return
    const dx = e.clientX - first.x
    const dy = e.clientY - first.y
    if (!moved.current && Math.hypot(dx, dy) < 5) return
    moved.current = true
    const width = Math.min(e.currentTarget.clientWidth, e.currentTarget.clientHeight * 16 / 9)
    if (width) onDrag({ step: first.origin.step, x: first.origin.x + dx / width, y: first.origin.y + dy / width })
  }
  return (
    <div className={'show-catcher' + (position ? ' orbit-surface' : '')}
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
