import type { Viewport } from './presentation'

export const ZOOM = { min: 50, max: 200, step: 10 }
export const CENTER = { x: 0, y: 0 }
type Offset = typeof CENTER

export interface SlideZoom {
  percent: number
  /** Only fixed canvases pan. Distances are fractions of the fitted slide, independent of screen size. */
  pan?: Offset
}

export function zoomStep(percent: number, direction: number) {
  return direction === 0 ? 100 : Math.max(ZOOM.min, Math.min(ZOOM.max, percent + direction * ZOOM.step))
}

// Half the extra width or height lies on either side of the centered slide.
const panLimit = (percent: number) => (percent - 100) / 200

export function clampPan(offset: Offset, percent: number): Offset {
  if (percent <= 100) return CENTER
  const limit = panLimit(percent)
  const clamp = (n: number) => Math.max(-limit, Math.min(limit, n))
  return { x: clamp(offset.x), y: clamp(offset.y) }
}

/** Resize the CSS viewport before scaling so media queries, wrapping and resize handlers
 * see the same available space as browser zoom. A preview uses the audience's viewport. */
export function slidePlacement(canvas: Viewport | null, fit: number, radius: number, zoom?: SlideZoom) {
  const factor = (zoom?.percent ?? 100) / 100
  const scale = (canvas ? fit : 1) * factor
  const layout = zoom?.pan ? 1 : factor
  const borderRadius = radius && scale > 0 ? radius / scale : undefined
  const size = {
    width: canvas ? canvas.width / layout : `${100 / layout}%`,
    height: canvas ? canvas.height / layout : `${100 / layout}%`,
  }
  if (!zoom?.pan || factor <= 1) {
    return { ...size, borderRadius, transform: `translate(-50%, -50%) scale(${scale})` }
  }

  // A fixed slide keeps its declared dimensions. Clip on the iframe itself to keep the
  // same visible rectangle in both windows without a clipping parent around the webview.
  const { x, y } = clampPan(zoom.pan, zoom.percent)
  const edge = panLimit(zoom.percent)
  const inset = [edge - y, edge + x, edge + y, edge - x].map((n) => `${100 * n / factor}%`).join(' ')
  return {
    ...size,
    transform: `translate(-50%, -50%) scale(${scale}) translate(${100 * x / factor}%, ${100 * y / factor}%)`,
    clipPath: `inset(${inset} round ${borderRadius ?? 0}px)`,
  }
}
