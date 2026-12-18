// Run with Node 22.12+ using node --experimental-strip-types --test scripts/test-slide-zoom.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { clampPan, slidePlacement, zoomStep } from '../apps/desktop/src/slideZoom.ts'

const canvas = { width: 1200, height: 750 }

test('zoom is bounded and a reset always returns to the fitted slide', () => {
  assert.equal(zoomStep(100, 1), 110)
  assert.equal(zoomStep(50, -1), 50)
  assert.equal(zoomStep(200, 1), 200)
  assert.equal(zoomStep(170, 0), 100)
})

test('responsive slides reflow at the same viewport on the audience screen and in previews', () => {
  for (const percent of [50, 100, 120, 200]) {
    const audience = slidePlacement(null, 0, 0, { percent })
    const preview = slidePlacement(canvas, 0.5, 12, { percent })
    assert.ok(Math.abs(parseFloat(audience.width) * 12 - preview.width) < 1e-6)
    assert.ok(Math.abs(parseFloat(audience.height) * 7.5 - preview.height) < 1e-6)
    assert.equal(preview.width * (percent / 100), canvas.width)
    assert.equal(preview.borderRadius * (percent / 100) * 0.5, 12)
  }
})

test('fixed slides retain layout and can pan only within the visible crop', () => {
  const pan = clampPan({ x: -1, y: 1 }, 200)
  assert.deepEqual(pan, { x: -0.5, y: 0.5 })
  const placed = slidePlacement(canvas, 0.5, 12, { percent: 200, pan })
  assert.equal(placed.width, canvas.width)
  assert.equal(placed.height, canvas.height)
  assert.equal(placed.clipPath, 'inset(0% 0% 50% 50% round 12px)')
  assert.deepEqual(clampPan(pan, 120), { x: -0.1, y: 0.1 })
  assert.deepEqual(clampPan(pan, 100), { x: 0, y: 0 })
  assert.equal(slidePlacement(canvas, 1, 0, { percent: 80, pan }).clipPath, undefined)
})
