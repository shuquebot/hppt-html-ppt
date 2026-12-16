// Run with Node 22.12+ using node --experimental-strip-types --test scripts/test-edit.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { fieldsOf, retype, paint, applyChanges } from '../apps/desktop/src/patchDeck.ts'
import { begin, record, travel } from '../apps/desktop/src/editHistory.ts'

test('direct edit preserves source and escapes markup, including preview-only instrumentation', () => {
  const src = '<!DOCTYPE html><title>Talk</title><section class="slide"><p> 今晚 19:30 开场 </p>' +
    '<img src="x.png"><video><source src="v.mp4"></video></section><script>let keep = 1</script>'
  const fields = fieldsOf(src)
  assert.deepEqual(fields.map(f => f.kind), ['text', 'image', 'video'])
  assert.equal(applyChanges(src, fields, new Map()), src)
  const [line, image, video] = fields
  const bold = paint(retype(line, '今晚 20:00 <开场>'), 3, 8, 'bold')
  const edits = new Map([[line.start, paint(bold, 3, 8, 'color', '#ffb642')],
    [image.start, { value: 'gold.png' }], [video.start, { value: 'gold.mp4' }]])
  assert.match(applyChanges(src, fields, edits, true), /data-hppt-field/)
  assert.equal(applyChanges(src, fields, edits), src
    .replace('19:30 开场', '<span style="font-weight:700;color:#ffb642">20:00</span> &lt;开场&gt;')
    .replace('x.png', 'gold.png').replace('v.mp4', 'gold.mp4'))
})

test('undo groups typing, follows the edited step, and clears redo on a new branch', () => {
  const add = (h, id, value, step, typing = false) =>
    record(h, new Map(h.edits).set(id, { value }), id, step, typing)
  let h = add(begin(), 1, 'a', 0, true)
  h = add(h, 1, 'ab', 0, true)
  assert.equal(h.past.length, 1)
  const typed = h.edits
  h = add(h, 3, 'image.png', 0)
  const saved = h.edits
  h = add(h, 4, 'movie.mp4', 1)
  const one = travel(h, false)
  assert.equal(one.step, 1)
  assert.equal(one.history.edits, saved)
  const two = travel(one.history, false)
  assert.equal(two.step, 0)
  assert.equal(two.history.edits, typed)
  assert.equal(travel(two.history, true).history.edits, saved)
  assert.equal(travel(two.history, false).history.edits.size, 0)
  assert.equal(travel(add(two.history, 1, 'new', 0), true), undefined)
})

test('keeps media aspect ratio and updates declared audio and video MIME types', () => {
  const html = '<img style="width:50%" src="a"><audio><source type="audio/wav" src="b"></audio><video src="v"></video>'
  const fields = fieldsOf(html)
  assert.deepEqual(fields.map(f => f.kind), ['image', 'audio', 'video'])
  const changes = new Map([
    [fields[0].start, { value:'data:image/png;base64,AA==', box:{ width:450,height:300,fit:'fill',intrinsic:900 } }],
    [fields[1].start, { value:'data:audio/mpeg;base64,AA==' }],
  ])
  const result = applyChanges(html, fields, changes)
  assert.ok(result.includes('width:50%;aspect-ratio:450/300;object-fit:cover'))
  assert.ok(result.includes('type="audio/mpeg"'))
  assert.deepEqual(fieldsOf(result).map(f => f.kind), ['image', 'audio', 'video'])
})
