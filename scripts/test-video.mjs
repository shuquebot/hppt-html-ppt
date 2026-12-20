import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const read = (file) => readFileSync(new URL('../apps/desktop/src-tauri/src/' + file, import.meta.url), 'utf8')
const flush = () => new Promise(setImmediate)

function setup({ automatic = true, live = true, output = false, fail = 'NotAllowedError' } = {}) {
  const reports = [], handlers = {}, documentHandlers = {}
  const parent = { postMessage: (m) => { if (m.type === 'video') reports.push(m.status) } }
  class Media extends EventTarget {
    isConnected = true
    paused = true
    get muted() { return this.silent || false }
    set muted(value) { this.silent = value }
    get volume() { return 1 }
    set volume(value) {}
    play() { return Promise.reject(new DOMException('rejected', fail)) }
    pause() { this.paused = true }
  }
  class Video extends Media {}
  const video = new Video()
  const window = {
    parent, HTMLMediaElement: Media, hppt: { steps: 3, goto() {} },
    addEventListener: (name, fn) => { handlers[name] = fn },
  }
  const document = {
    title: 'test', readyState: 'complete', querySelectorAll: () => [video], querySelector: () => null,
    addEventListener: (name, fn) => { documentHandlers[name] = fn },
  }
  vm.runInNewContext(read('bridge.js'), {
    window, document, location: { search: '' }, URLSearchParams, navigator: {}, Event, DOMException,
    HTMLMediaElement: Media, HTMLVideoElement: Video, setTimeout, clearTimeout,
  })
  const send = (type, data = {}) => handlers.message({ source: parent, data: { hppt: 1, type, ...data } })
  let requested = 0, cancelled = 0
  video.addEventListener('hppt-video-request', (event) => { event.preventDefault(); requested++ })
  video.addEventListener('hppt-video-cancel', () => { cancelled++ })
  send('audio', { videoLive: live, videoOutput: output, videoRetry: automatic, muted: true })
  return {
    video, send, reports, counts: () => [requested, cancelled],
    playing() {
      video.paused = false
      documentHandlers.playing({ target: video })
      video.dispatchEvent(new Event('playing'))
    },
  }
}

test('blocked play resolves only once the original muted element starts', async () => {
  const f = setup()
  const p = f.video.play()
  await flush()
  assert.deepEqual(f.counts(), [1, 0])
  assert.equal(f.video.silent, true)
  f.playing()
  await p
  assert.deepEqual(f.reports, ['playing'])
})

test('manual retry targets only the blocked step and works with automatic retry off', async () => {
  const f = setup({ automatic: false })
  await assert.rejects(f.video.play(), { name: 'NotAllowedError' })
  assert.deepEqual(f.reports, ['blocked'])
  f.send('retry-video', { index: 1 })
  assert.deepEqual(f.counts(), [0, 0])
  f.send('retry-video', { index: 0 })
  f.send('retry-video', { index: 0 })
  assert.equal(f.counts()[0], 1)
  f.playing()
  assert.equal(f.reports.at(-1), 'playing')
})

test('pause and fast navigation cancel queued native playback', async () => {
  for (const action of [(f) => f.video.pause(), (f) => f.send('goto', { index: 1 })]) {
    const f = setup()
    const p = f.video.play()
    await flush()
    action(f)
    await assert.rejects(p, { name: 'AbortError' })
    assert.deepEqual(f.counts(), [1, 1])
    f.send('retry-video', { index: 0 })
    assert.equal(f.counts()[0], 1)
  }
})

test('inactive copies and decode errors never request native playback', async () => {
  for (const options of [{ live: false }, { fail: 'NotSupportedError' }]) {
    const f = setup(options)
    await assert.rejects(f.video.play())
    assert.equal(f.counts()[0], 0)
    assert.deepEqual(f.reports, options.live === false ? [] : ['error'])
  }
})

test('native rejection offers recovery without an infinite retry loop', async () => {
  const f = setup()
  const p = f.video.play()
  await flush()
  f.video.dispatchEvent(new Event('hppt-video-failed'))
  await assert.rejects(p, { name: 'NotAllowedError' })
  assert.equal(f.counts()[0], 1)
  assert.deepEqual(f.reports, ['blocked'])
})

test('isolated player only retries connected live videos, coalesces requests and drops stale steps', async () => {
  const handlers = {}
  const parent = {}
  let sent = 0, played = 0
  class Video {
    paused = true
    isConnected = true
    async play() { played++ }
  }
  const video = new Video()
  const world = {
    window: { webkit: { messageHandlers: { resumeVideo: { postMessage() { sent++ } } } } },
    parent, location: { protocol: 'hpptdeck:', search: '' }, URLSearchParams, HTMLVideoElement: Video,
    addEventListener: (name, fn) => { handlers[name] = fn },
  }
  vm.runInNewContext(read('video.js'), world)
  const configure = (props, source = parent) => handlers.message({
    source, data: { hppt: 1, type: 'audio', videoLive: true, ...props },
  })
  const request = () => handlers['hppt-video-request']({ composedPath: () => [video], preventDefault() {} })
  configure({}, {})
  request()
  configure({ staging: true })
  request()
  configure({ preview: true })
  request()
  assert.equal(sent, 0)
  configure({})
  request()
  request()
  assert.equal(sent, 1)
  configure({ type: 'goto' })
  world.hpptResumeVideo()
  assert.equal(played, 0)
  request()
  video.isConnected = false
  world.hpptResumeVideo()
  assert.equal(played, 0)
  video.isConnected = true
  request()
  world.hpptResumeVideo()
  assert.equal(played, 1)
})

test('public output holds the frame, accepts a later retry, and cancels cleanly on navigation', async () => {
  const f = setup({ automatic: false, output: true })
  const p = f.video.play()
  await flush()
  assert.deepEqual(f.reports, ['blocked'])
  f.send('retry-video', { index: 0 })
  f.video.dispatchEvent(new Event('hppt-video-failed'))
  assert.equal(f.reports.at(-1), 'blocked')
  f.send('retry-video', { index: 0 })
  f.playing()
  await p
  assert.equal(f.counts()[0], 2)
  assert.equal(f.reports.at(-1), 'playing')
  const g = setup({ automatic: false, output: true })
  const q = g.video.play()
  await flush()
  g.send('goto', { index: 1 })
  await assert.rejects(q, { name: 'AbortError' })
  g.send('retry-video', { index: 1 })
  assert.equal(g.counts()[0], 0)
})
