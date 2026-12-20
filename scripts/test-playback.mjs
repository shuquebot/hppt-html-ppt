import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const native = new URL('../apps/desktop/src-tauri/', import.meta.url)
const bridge = readFileSync(new URL('src/bridge.js', native), 'utf8')

function frame(view = '', options = {}) {
  const calls = []
  const frames = []
  const handlers = {}
  const parent = { postMessage() {} }
  const window = {
    name: '', devicePixelRatio: 2, parent,
    hppt: {
      steps: 42, goto: (i) => calls.push(i), replay: () => calls.push('replay'),
      ...options.api,
    },
    matchMedia: () => ({ matches: !!options.reduced }),
    addEventListener: (type, handler) => { handlers[type] = handler },
    requestAnimationFrame: (callback) => frames.push(callback),
  }
  const document = {
    readyState: 'complete', title: 'Sample', addEventListener() {},
    documentElement: { classList: { contains: () => false } },
    querySelector: (selector) => selector.startsWith('button') ? options.button : null,
    querySelectorAll: () => [],
  }
  const location = { search: '?hppt-view=' + view }
  vm.runInNewContext(bridge, { document, window, location, navigator: {}, URLSearchParams, setTimeout() {} })
  const go = (index, action) => handlers.message({ source: parent, data: { hppt: 1, type: 'goto', index, action } })
  const tick = (ms) => frames.splice(0).forEach((callback) => callback(ms))
  return { calls, window, go, tick }
}

test('ordinary seeks stay instant, Previous replays once and R stays on the current step', () => {
  const { go, calls } = frame()
  go(9)
  go(8, 'back')
  go(8, 'replay')
  assert.deepEqual(calls, [9, 8, 'replay', 'replay'])
  const reduced = frame('', { reduced: true })
  reduced.go(4, 'back')
  assert.deepEqual(reduced.calls, [4])
})

test('legacy replay control and superseded asynchronous seeks', async () => {
  let clicks = 0
  let resolve
  const legacy = frame('', { api: { replay: undefined }, button: { click() { clicks++ } } })
  legacy.go(2, 'back')
  assert.equal(clicks, 1)
  const asyncDeck = frame('', { api: { goto: (i) => i === 2 ? new Promise((done) => { resolve = done }) : undefined } })
  asyncDeck.go(2, 'back')
  asyncDeck.go(7)
  resolve()
  await new Promise(setImmediate)
  assert.deepEqual(asyncDeck.calls, [])
})

test('audience retains native timing, previews limit draws and still honor cancellation', () => {
  for (const [role, dpr, expected] of [['', 2, 60], ['smooth', 1, 60], ['monitor', 1, 15], ['preview', 1, 4]]) {
    const { window, tick, go } = frame(role)
    assert.equal(window.devicePixelRatio, dpr)
    let count = 0
    function draw() {
      count++
      window.requestAnimationFrame(draw)
    }
    window.requestAnimationFrame(draw)
    for (let i = 0; i < 60; i++) tick(i * 1000 / 60)
    assert.equal(count, expected)
    if (role === 'preview') {
      const id = window.requestAnimationFrame(() => count++)
      window.cancelAnimationFrame(id)
      go(4)
      tick(990)
      assert.equal(count, expected + 1)
    }
  }
})

// Run the shipped phone page against a controllable WebSocket and clock.
function phone() {
  const page = readFileSync(new URL('remote/index.html', native), 'utf8')
  const elements = new Map()
  const sent = []
  let socket
  let timeout
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, classList: { toggle() {} }, setAttribute() {},
      addEventListener(type, handler) { this[type] = handler },
    })
    return elements.get(id)
  }
  class WebSocket {
    static OPEN = 1
    readyState = 1
    constructor() { socket = this }
    send(json) { sent.push(JSON.parse(json)) }
    close() { this.readyState = 3 }
  }
  const document = {
    documentElement: {}, getElementById: element, addEventListener() {}, querySelectorAll: () => [],
  }
  vm.runInNewContext(page.split('<script>')[1].split('</script>')[0], {
    document, WebSocket, navigator: {}, location: { pathname: '/r/' + 'a'.repeat(32) },
    sessionStorage: { getItem: (key) => key.endsWith('secret') ? 'secret' : null, setItem() {} },
    setInterval() {}, clearInterval() {}, clearTimeout() {}, setTimeout(fn, ms) { if (ms === 5000) timeout = fn },
  })
  const receive = (data) => socket.onmessage({ data: JSON.stringify(data) })
  const state = (step, extra) => receive({ type: 'state', step, total: 42, ...extra })
  receive({ type: 'paired', secret: 'secret' })
  state(6)
  function touch(op) {
    const button = element(op)
    button.pointerdown({ pointerType: 'touch', isPrimary: true })
    button.click({ detail: 1 })
  }
  return { touch, sent, state, receive, element, expire: () => timeout() }
}

test('phone sends once on contact and serializes rapid taps across delayed state updates', () => {
  const { touch, sent, state, receive, element } = phone()
  touch('next')
  touch('next')
  touch('prev')
  receive({ type: 'received', seq: 1 })
  assert.equal(element('conn').textContent, 'Received')
  state(6) // unrelated timer update
  assert.deepEqual(sent, [{ op: 'next', from: 6, seq: 1 }])
  state(7)
  state(8)
  state(7)
  assert.deepEqual(sent.map((s) => s.from), [6, 7, 8])
  assert.equal(element('conn').textContent, '')
})

test('phone clears queued taps on correction, external jumps and lost connections', () => {
  for (const cancel of [(p) => p.state(6, { rejected: 1 }), (p) => p.state(24), (p) => p.expire()]) {
    const p = phone()
    p.touch('next')
    p.touch('next')
    cancel(p)
    p.state(7)
    assert.equal(p.sent.length, 1)
  }
})

test('a phone tap restores a blank screen before advancing', () => {
  const p = phone()
  p.state(6, { blank: 'black' })
  p.touch('next')
  p.touch('next')
  p.state(6)
  assert.deepEqual(p.sent.map((s) => s.from), [6, 6])
})

test('video button waits for playback, ignores double taps and leaves navigation independent', () => {
  const { element, state, receive, sent } = phone()
  const play = element('play')
  assert.equal(play.hidden, true)
  state(6, { video: 12 })
  assert.equal(play.hidden, false)
  play.click()
  play.click()
  assert.deepEqual(sent, [{ op: 'play', from: 6, video: 12, seq: 1 }])
  receive({ type: 'received', seq: 1 })
  state(6, { video: 12 })
  assert.equal(play.hidden, false)
  assert.equal(play.disabled, true)
  state(6, { video: 13 })
  assert.equal(play.disabled, false)
  state(6, { blank: 'black', video: 13 })
  assert.equal(play.hidden, true)
  state(6, { video: 0 })
  assert.equal(play.hidden, true)
  play.click()
  element('next').click({ detail: 1 })
  assert.deepEqual(sent.at(-1), { op: 'next', from: 6, seq: 2 })
})
