/*! HPPT bridge. Injected as the first script of every deck; runs inside the sandbox. */
// Finds the deck's window.hppt object (or the legacy window.huique alias), reports it to
// the host with postMessage, and runs goto() on request. Everything sent to the host is
// plain data that the host validates again; the host never trusts this script.
(function () {
  'use strict'
  var host = window.parent
  if (!host || host === window) return

  var MAX_STEPS = 2000
  var WAIT_AFTER_LOAD_MS = 4000
  var api = null
  var announced = false
  var loadedAt = 0

  // Only sandboxed copies on the console get a frame budget. Preserve the CSS
  // viewport for layout, but avoid full Retina buffers on small preview canvases.
  var view = new URLSearchParams(location.search).get('hppt-view')
  if (!view && (location.protocol === 'about:' || location.protocol === 'data:')) view = window.name.replace(/^hppt-/, '')
  var preview = view === 'preview' || view === 'thumbnail'
  var refreshPreview = function () {}
  if (preview || view === 'monitor' || view === 'smooth') {
    try {
      if (window.devicePixelRatio > 1) Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
    } catch (_) { /* Some webviews expose a non-configurable devicePixelRatio. */ }
    if (preview || view === 'monitor') refreshPreview = limitFrames(view === 'monitor' ? 15 : 4)
  }

  // Keep callback order, cancellation, and the native frame timestamp. Callbacks
  // registered during dispatch belong to the next batch, even if one throws.
  function limitFrames(fps) {
    var nativeFrame = window.requestAnimationFrame.bind(window)
    var pending = new Map()
    var id = 0, last = -Infinity, scheduled = false
    function schedule() {
      if (!scheduled && pending.size) {
        scheduled = true
        nativeFrame(flush)
      }
    }
    function flush(now) {
      scheduled = false
      if (now - last >= 1000 / fps - 1) {
        last = now
        Array.from(pending.keys()).forEach(function (key) {
          var callback = pending.get(key)
          if (!callback) return
          pending.delete(key)
          try { callback(now) } catch (error) { setTimeout(function () { throw error }, 0) }
        })
      }
      schedule()
    }
    window.requestAnimationFrame = function (callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected an animation callback')
      pending.set(++id, callback)
      schedule()
      return id
    }
    window.cancelAnimationFrame = function (key) { pending.delete(key) }
    return function () { last = -Infinity }
  }

  function post(message) {
    message.hppt = 1
    try {
      host.postMessage(message, '*')
    } catch (e) {
      // The host is gone; nothing to do.
    }
  }

  function text(value, max) {
    return typeof value === 'string' ? value.slice(0, max) : undefined
  }

  function describe(deck) {
    var steps = []
    if (typeof deck.steps === 'number' && isFinite(deck.steps)) {
      var count = Math.min(MAX_STEPS, Math.floor(deck.steps))
      for (var i = 0; i < count; i++) steps.push({})
    } else if (Array.isArray(deck.steps)) {
      steps = deck.steps.slice(0, MAX_STEPS).map(function (s) {
        s = s || {}
        var page = typeof s.page === 'number' && isFinite(s.page) ? Math.floor(s.page) : undefined
        return { title: text(s.title, 80), note: text(s.note, 4000), page: page }
      })
    }
    if (!steps.length) return null
    return {
      version: typeof deck.version === 'number' ? deck.version : 1,
      title: text(deck.title, 120) || document.title.slice(0, 120),
      minutes: typeof deck.minutes === 'number' && isFinite(deck.minutes) ? deck.minutes : undefined,
      permissions: Array.isArray(deck.permissions)
        ? deck.permissions.filter(function (p) { return typeof p === 'string' }).slice(0, 8)
        : [],
      steps: steps,
    }
  }

  function find() {
    var deck = window.hppt || window.huique
    return deck && typeof deck.goto === 'function' && deck.steps ? deck : null
  }

  // A deck designed for a fixed canvas declares it; otherwise it adapts to the screen.
  // <meta name="hppt-viewport" content="width=1920, height=1080">
  function readViewport() {
    var meta = document.querySelector('meta[name="hppt-viewport"]')
    if (!meta) return null
    var content = String(meta.getAttribute('content') || '')
    var w = /width\s*=\s*(\d+)/i.exec(content)
    var h = /height\s*=\s*(\d+)/i.exec(content)
    if (!w || !h) return null
    var width = Number(w[1])
    var height = Number(h[1])
    if (width < 320 || height < 240 || width > 7680 || height > 4320) return null
    return { width: width, height: height }
  }

  function reportViewport() {
    var viewport = readViewport()
    // The reference runtime fits its own 1920 × 1080 stage on every resize.
    // Treat that canvas as fixed, otherwise it would undo the player's zoom.
    var stage = document.querySelector('.hppt-stage')
    if (!viewport && stage && stage.style.width === '1920px' && stage.style.height === '1080px' &&
        stage.style.transform.indexOf('scale(') === 0) {
      viewport = { width: 1920, height: 1080 }
    }
    if (viewport) post({ type: 'viewport', width: viewport.width, height: viewport.height })
  }

  // Compatibility stays inside the sandbox. Prefer an explicit protocol and
  // only derive a step list when the document exposes a bounded slide group.
  function builds(slide, reveal) {
    var groups = new Map()
    var selector = reveal ? '.fragment' : '.hppt-step, .fragment, [data-step], .step, .build'
    var items = slide.querySelectorAll(selector)
    for (var i = 0; i < items.length && groups.size < MAX_STEPS; i++) {
      var el = items[i]
      if (el.matches('aside, .notes, .hppt-note') || el.closest('aside.notes, .hppt-note')) continue
      // A visible list of numbered instructions is not a sequence of builds.
      if (!el.matches('.fragment, .hppt-step, [data-step]') && !hidden(el)) continue
      var id = el.getAttribute('data-fragment-index') || el.getAttribute('data-step')
      var key = id || el
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(el)
    }
    var keys = Array.from(groups.keys())
    if (keys.every(function (k) { return typeof k === 'string' && /^\d+$/.test(k) })) {
      keys.sort(function (a, b) { return Number(a) - Number(b) })
    }
    return keys.map(function (k) { return groups.get(k) })
  }

  function hidden(el) {
    var style = getComputedStyle(el)
    return el.hidden || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0'
  }

  function pagePlan(slides, reveal, render) {
    var steps = [], targets = [], current = -1
    for (var p = 0; p < slides.length && steps.length < MAX_STEPS; p++) {
      var slide = slides[p]
      var heading = slide.querySelector('h1,h2,h3')
      var notes = slide.querySelector('.hppt-note,aside.notes,[data-speaker-notes]')
      var title = slide.getAttribute('data-title') || (heading && heading.textContent) || ''
      var note = slide.getAttribute('data-notes') || (notes && notes.textContent) || ''
      var groups = builds(slide, reveal)
      for (var g = 0; g <= groups.length && steps.length < MAX_STEPS; g++) {
        steps.push({ title: title.trim().slice(0, 80), page: p + 1, note: note.trim().slice(0, 4000) })
        targets.push({ page: p, groups: groups, count: g })
      }
    }
    if (steps.length < 2) return null
    function go(i) {
      if (!Number.isInteger(i) || !targets[i] || current === i) return
      var target = targets[i]
      var from = current
      render(target, current >= 0 && i === current + 1)
      current = i
      if (!reveal) {
        window.dispatchEvent(new CustomEvent('hppt:step', { detail: { index: i, page: target.page + 1, from: from } }))
      }
    }
    go(0)
    return { steps: steps, goto: go }
  }

  function revealDeck() {
    var r = window.Reveal
    if (!r || typeof r.getSlides !== 'function' || typeof r.getIndices !== 'function' || typeof r.slide !== 'function') return null
    if (typeof r.isReady === 'function' && !r.isReady()) return null
    var slides = Array.from(r.getSlides()).slice(0, MAX_STEPS)
    var positions = slides.map(function (s) { return r.getIndices(s) })
    if (!positions.every(function (pos) { return pos && Number.isInteger(pos.h) })) return null
    return pagePlan(slides, true, function (target) {
      var pos = positions[target.page]
      r.slide(pos.h, pos.v || 0, target.count - 1)
    })
  }

  var entrances = new WeakMap()
  function setBuild(el, visible, animate) {
    var old = entrances.get(el)
    if (old) old.cancel()
    el.classList.toggle('hppt-shown', visible)
    el.classList.toggle('visible', visible)
    if (el.matches('.step, .build')) el.classList.toggle('show', visible)
    if (visible) el.hidden = false
    el.style.setProperty('visibility', visible ? 'visible' : 'hidden', 'important')
    el.style.opacity = visible ? '1' : '0'
    if (visible && getComputedStyle(el).display === 'none') el.style.setProperty('display', 'revert', 'important')
    if (animate && el.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      entrances.set(el, el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' }))
    }
  }

  function snapSlides() {
    // Also handle plain sections in a nested scrolling container.
    var containers = [document.body].concat(Array.from(document.querySelectorAll('main,article,.slides,section,div')).slice(0, 400))
    for (var parent of containers) {
      if (!parent || parent.children.length < 2 || parent.children.length > MAX_STEPS + 10) continue
      var scroll = parent === document.body ? document.scrollingElement : parent
      if (!scroll || getComputedStyle(scroll).scrollSnapType === 'none') continue
      var pages = Array.from(parent.children).filter(function (s) {
        return getComputedStyle(s).scrollSnapAlign !== 'none'
      })
      if (pages.length >= 2 && pages.length <= MAX_STEPS) return pages
    }
    return null
  }

  function markupDeck() {
    var snap = snapSlides()
    var selector = '.hppt-slide, .slide, [data-slide], .page, section[data-page], .slides > section'
    var first = snap ? snap[0] : document.querySelector(selector)
    if (!first) return null
    var slides = snap || Array.from(first.parentElement.children).filter(function (s) { return s.matches(selector) })
    if (slides.length > MAX_STEPS) return null
    var active = ['hppt-active', 'active', 'is-active', 'current', 'present', 'visible', 'show'].find(function (name) {
      return slides.filter(function (s) { return s.classList.contains(name) }).length === 1
    })
    var showing = slides.filter(function (s) { return !hidden(s) })
    var oneVisible = showing.length === 1
    var explicit = first.matches('.hppt-slide')
    if (!snap && !active && !explicit && !oneVisible) return null
    if (slides.length === 1 && !explicit && !first.querySelector('.fragment, .hppt-step, [data-step]')) return null
    var display = oneVisible ? getComputedStyle(showing[0]).display : 'block'
    var original = slides.map(function (s) { return s.style.display })
    var last = null
    return pagePlan(slides, false, function (target, forward) {
      var page = slides[target.page]
      document.documentElement.classList.toggle('hppt-jump', !forward)
      if (snap) {
        page.scrollIntoView({ block: 'start', inline: 'start', behavior: 'instant' })
      } else if (page !== last) {
        slides.forEach(function (s) {
          var on = page === s
          if (active) s.classList.toggle(active, on)
          if (explicit) s.classList.toggle('hppt-active', on)
          if (s.hasAttribute('aria-hidden')) s.setAttribute('aria-hidden', String(!on))
          if (on) s.hidden = false
          if (!on) s.style.setProperty('display', 'none', 'important')
        })
        page.style.display = original[target.page] === 'none' ? '' : original[target.page]
        if (getComputedStyle(page).display === 'none') page.style.setProperty('display', display, 'important')
        if (hidden(page)) {
          page.style.setProperty('visibility', 'visible', 'important')
          page.style.setProperty('opacity', '1', 'important')
        }
      }
      target.groups.forEach(function (group, n) {
        group.forEach(function (el) { setBuild(el, n < target.count, forward && n === target.count - 1) })
      })
      last = page
    })
  }

  function poll() {
    if (announced) return
    var deck, info
    try {
      deck = find()
      info = deck && describe(deck)
    } catch (e) {
      // Malformed protocol objects must not prevent fallback detection.
    }
    if (info) {
      api = deck
      if (!preview && view !== 'monitor' && document.querySelector('.hppt-slide video[preload="none"][src^="assets/"]')) {
        mediaSteps = info.steps
        prepareMedia(0)
      }
      announced = true
      post({ type: 'ready', protocol: window.hppt === deck ? 'hppt' : 'huique', deck: info })
      return
    }
    if (loadedAt && Date.now() - loadedAt > WAIT_AFTER_LOAD_MS) {
      announced = true
      try {
        api = revealDeck() || markupDeck()
        if (api) {
          post({ type: 'ready', protocol: 'auto', deck: describe(api) })
          return
        }
      } catch (e) {
        api = null
      }
      // No reliable mapping. Keep the original page visible and offer the repair Skill.
      post({ type: 'ready', protocol: 'single', deck: { title: document.title.slice(0, 120), steps: [{}] } })
      return
    }
    setTimeout(poll, 100)
  }

  // Only the audience copy hints at one upcoming packaged video. Do not
  // start playback, seek the deck, or load remote URLs to warm a preview.
  var mediaSteps, mediaTimer, warmed
  function prepareMedia(index) {
    if (!mediaSteps) return
    clearTimeout(mediaTimer)
    mediaTimer = setTimeout(function () {
      var slides = document.querySelectorAll('.hppt-slide')
      if (!mediaSteps[index] || !slides[mediaSteps[index].page - 1]) return
      function slideOf(step) { return slides[step.page - 1] }
      var nearby = mediaSteps.slice(index, index + 3).map(slideOf)
      if (warmed && nearby.indexOf(warmed.closest('.hppt-slide')) < 0) {
        if (warmed.preload === 'metadata') warmed.preload = 'none'
        warmed = null
      }
      if (warmed) return
      for (var i = 0; i < nearby.length; i++) {
        if (!nearby[i]) continue
        var video = nearby[i].querySelector('video[preload="none"][src^="assets/"]:not([autoplay])')
        if (!video || !video.paused || video.readyState) continue
        warmed = video
        video.preload = 'metadata'
        break
      }
    }, 200)
  }

  // A deck may expose its own replay command. Older HPPT decks also expose
  // a dedicated navigation button that resets their private animation state.
  function replayCommand() {
    if (api !== window.hppt) return null
    if (typeof api.replay === 'function') return function () { return api.replay() }
    var button = document.querySelector('button[data-nav="replay"]:not(:disabled)')
    return button && !button.form ? function () { button.click() } : null
  }

  function replayCss() {
    var slide = document.querySelector('.hppt-slide.hppt-active')
    if (!slide) return
    // The reference runtime uses transitions. Restore just the latest group
    // in first-appearance order without changing the logical step or notes.
    var groups = new Map()
    slide.querySelectorAll('.hppt-step.hppt-shown').forEach(function (el) {
      var key = el.getAttribute('data-step') || el
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(el)
    })
    var group = Array.from(groups.values()).pop() || [slide]
    var name = groups.size ? 'hppt-shown' : 'hppt-active'
    document.documentElement.classList.add('hppt-jump')
    group.forEach(function (el) { el.classList.remove(name) })
    void slide.offsetWidth
    document.documentElement.classList.remove('hppt-jump')
    group.forEach(function (el) { el.classList.add(name) })
    if (!slide.getAnimations) return
    slide.getAnimations({ subtree: true }).forEach(function (animation) {
      if (animation.animationName && animation.effect && animation.effect.getTiming().iterations !== Infinity) {
        animation.currentTime = 0
        animation.play()
      }
    })
  }

  var navigation = 0
  window.addEventListener('message', function (event) {
    if (event.source !== host) return
    var message = event.data
    if (message && message.hppt === 1 && message.type === 'audio') return configureAudio(message)
    // A step thumbnail is requested only after the show has identified this deck.
    if (message && message.hppt === 1 && message.type === 'step-preview') WAIT_AFTER_LOAD_MS = 250
    if (message && message.hppt === 1 && message.type === 'retry-video' && message.index === videoStep) return retryBlocked(false)
    if (!message || message.hppt !== 1 || message.type !== 'goto') return
    leaveVideos(message.index)
    scheduleAutoplay()
    var finished = false
    function finish(ok) {
      if (finished) return
      finished = true
      post({ type: 'shown', index: message.index, seq: message.seq, ok: ok })
    }
    if (!api) return finish(true)
    var token = ++navigation
    refreshPreview()
    prepareMedia(message.index)
    try {
      var manual = message.action === 'replay'
      var back = message.action === 'back' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      var replay = (manual || back) && replayCommand()
      var result = manual && replay ? replay() : api.goto(message.index)
      // Reference-runtime decks commit their state synchronously and then wait
      // for transitions. Restart before the first paint, without visiting another
      // step. Other async decks must finish seeking before they can replay.
      function afterSeek() {
        if (finished || token !== navigation) return
        if (back && replay) {
          // A newly entered media step already started its own playback.
          if (allMedia().some(function (el) { return !el.paused && el.closest('.hppt-slide.hppt-active') })) return
          return replay()
        }
        if (!replay && api === window.hppt) replayCss()
      }
      if (back || (manual && !replay)) {
        if (result && typeof result.then === 'function' && !document.documentElement.classList.contains('hppt-jump')) {
          result = Promise.resolve(result).then(afterSeek)
        } else {
          var resumed = afterSeek()
          if (resumed && typeof resumed.then === 'function') result = Promise.all([result, resumed])
        }
      }
      if (result && typeof result.then === 'function') {
        result.then(function () { finish(true) }, function () { finish(false) })
        setTimeout(function () { finish(false) }, 5000)
      } else {
        finish(true)
      }
    } catch (error) {
      post({ type: 'error', message: String((error && error.message) || error).slice(0, 300) })
      finish(false)
    }
  })

  // ---------- Sound and microphone (spec §7) ----------
  // The host decides where sound goes, how loud it is, and whether this copy of the deck may
  // make any sound or hear the microphone at all. Until the host has said so, the deck is
  // silent: a preview must never be heard, not even for a moment.
  var MAX_ID = 300
  var sound = { muted: true, volume: 1, sinkId: '', sinkLabel: '', mic: 'deny' }
  var configured = false
  var configWaiters = []
  // True while a newly chosen output is being looked up, so nothing plays on the old one.
  var routing = false
  var routeSeq = 0
  // The chosen output's id as this frame knows it ('' = system default). Device ids are
  // private to each origin, so the host's id usually means nothing here; the label decides.
  var sinkHere = ''
  var heard = false

  var MediaProto = window.HTMLMediaElement && HTMLMediaElement.prototype
  var NativeContext = window.AudioContext || window.webkitAudioContext
  var nativeMediaSink = MediaProto && typeof MediaProto.setSinkId === 'function' ? MediaProto.setSinkId : null
  var nativeContextSink =
    NativeContext && typeof NativeContext.prototype.setSinkId === 'function' ? NativeContext.prototype.setSinkId : null
  var devices = navigator.mediaDevices
  var nativeEnumerate = devices && typeof devices.enumerateDevices === 'function' ? devices.enumerateDevices.bind(devices) : null
  function silenced() {
    return sound.muted || routing || !configured
  }

  function domError(name, message) {
    try {
      return new DOMException(message, name)
    } catch (e) {
      var error = new Error(message)
      error.name = name
      return error
    }
  }

  // The deck made, or tried to make, a sound. Reported once so the host can say where it goes.
  function noteSound() {
    if (heard) return
    heard = true
    post({ type: 'sound' })
  }

  // Media elements. The deck keeps seeing the muted and volume values it set itself; the
  // element really plays with the host's mute and volume applied on top.
  var mediaState = null
  var trackedMedia = typeof Set === 'function' ? new Set() : null
  var sinkOf = typeof WeakMap === 'function' ? new WeakMap() : null
  var pendingSink = typeof WeakMap === 'function' ? new WeakMap() : null

  function wrapMediaProperty(name, check) {
    var native = Object.getOwnPropertyDescriptor(MediaProto, name)
    if (!native || !native.get || !native.set) return null
    var wanted = new WeakMap()
    Object.defineProperty(MediaProto, name, {
      configurable: true,
      enumerable: native.enumerable,
      get: function () {
        return wanted.has(this) ? wanted.get(this) : native.get.call(this)
      },
      set: function (value) {
        // Out-of-range values throw exactly as they would without the bridge.
        if (check) check.call(this, value, native)
        wanted.set(this, name === 'volume' ? Number(value) : !!value)
        applyMedia(this)
      },
    })
    return {
      wanted: function (el) {
        if (!wanted.has(el)) wanted.set(el, native.get.call(el))
        return wanted.get(el)
      },
      set: function (el, value) {
        try {
          native.set.call(el, value)
        } catch (e) {
          // A detached or broken element; nothing to apply.
        }
      },
    }
  }

  function routeMedia(el) {
    if (!nativeMediaSink || !sinkOf) return null
    var current = sinkOf.has(el) ? sinkOf.get(el) : ''
    if (current === sinkHere) return pendingSink.get(el) || null
    sinkOf.set(el, sinkHere)
    var target = sinkHere
    var promise = Promise.resolve()
      .then(function () {
        return nativeMediaSink.call(el, target)
      })
      .catch(function (error) {
        sinkOf.set(el, current)
        reportRoute('failed', String((error && error.name) || error).slice(0, 60))
      })
      .then(function () {
        if (pendingSink.get(el) === promise) pendingSink.delete(el)
      })
    pendingSink.set(el, promise)
    return promise
  }

  function applyMedia(el) {
    if (!mediaState) return
    if (trackedMedia) trackedMedia.add(el)
    var pending = routeMedia(el)
    mediaState.volume.set(el, Math.max(0, Math.min(1, mediaState.volume.wanted(el) * sound.volume)))
    var wantMuted = mediaState.muted.wanted(el)
    if (pending) {
      // Never let a sound start on the old output while switching to the new one.
      mediaState.muted.set(el, true)
      pending.then(function () {
        mediaState.muted.set(el, silenced() || mediaState.muted.wanted(el))
      })
    } else {
      mediaState.muted.set(el, silenced() || wantMuted)
    }
  }

  function allMedia() {
    var list = Array.prototype.slice.call(document.querySelectorAll('audio, video'))
    if (trackedMedia) {
      trackedMedia.forEach(function (el) {
        // Forget detached elements that are done playing (one-shot sound effects).
        if (!el.isConnected && (el.paused || el.ended)) trackedMedia.delete(el)
        else if (list.indexOf(el) < 0) list.push(el)
      })
    }
    return list
  }

  if (MediaProto && typeof WeakMap === 'function') {
    mediaState = {
      muted: wrapMediaProperty('muted'),
      volume: wrapMediaProperty('volume', function (value, native) {
        if (!(Number(value) >= 0 && Number(value) <= 1)) native.set.call(this, value)
      }),
    }
    if (!mediaState.muted || !mediaState.volume) mediaState = null
  }

  // Recover only videos the live deck actually tried to play. Preserve play()'s
  // promise so the deck's own fallback UI never flashes during a successful retry.
  var videoLive = false
  var retryVideo = false
  var videoStep = 0
  var videoEpoch = 0
  var videoOutput = false
  var blockedVideos = new Map()
  var retries = new Map()
  var attempts = new WeakMap()
  var autoplayTimer
  var handledAutoplay = new WeakSet()

  // Declarative autoplay can fail without a rejected play() promise. Give
  // WebKit first chance, then try once for a visible, never-started element.
  function scheduleAutoplay() {
    if (!videoLive || !document.querySelector('video[autoplay]')) return
    clearTimeout(autoplayTimer)
    autoplayTimer = setTimeout(function () {
      // A non-key projector WKWebView may report document.hidden even on stage.
      if (!videoLive) return
      document.querySelectorAll('video[autoplay]').forEach(function (el) {
        if (handledAutoplay.has(el) || attempts.has(el) || !el.paused || el.ended || el.currentTime) return
        var rect = el.getBoundingClientRect()
        if (!rect.width || !rect.height || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return
        for (var node = el; node; node = node.parentElement) {
          if (hidden(node) || node.getAttribute('aria-hidden') === 'true') return
        }
        handledAutoplay.add(el)
        el.play().catch(function () {})
      })
    }, 350)
  }

  function videoStatus(status) {
    if (videoLive) post({ type: 'video', status: status, index: videoStep })
  }

  function cancelVideo(el) {
    attempts.delete(el)
    blockedVideos.delete(el)
    var cancel = retries.get(el)
    if (cancel) cancel()
  }

  function leaveVideos(index) {
    videoEpoch++
    videoStep = index
    blockedVideos.clear()
    retries.forEach(function (cancel) { cancel() })
    videoStatus('idle')
  }

  function recoverVideo(el, error, manual) {
    if (!videoLive || !el.isConnected || !el.paused) return Promise.reject(error)
    return new Promise(function (resolve, reject) {
      function finish(failure) {
        if (retries.get(el) !== cancel) return
        retries.delete(el)
        if (videoOutput) blockedVideos.delete(el)
        clearTimeout(timer)
        el.removeEventListener('playing', success)
        el.removeEventListener('hppt-video-failed', blocked)
        el.removeEventListener('error', failed)
        if (failure) {
          if (timer) el.dispatchEvent(new Event('hppt-video-cancel', { composed: true }))
          reject(failure)
        } else resolve()
      }
      function success() { finish() }
      function cancel() { finish(domError('AbortError', 'Playback cancelled')) }
      function blocked() {
        if (retries.get(el) !== cancel) return
        clearTimeout(timer)
        // Keep the deck's play promise pending on the public output. Rejecting
        // here would make the deck put its own retry dialog over the poster.
        blockedVideos.set(el, videoOutput ? request : null)
        if (videoOutput && !el.poster && el.readyState < 2) el.preload = 'auto'
        videoStatus('blocked')
        if (!videoOutput) finish(error)
      }
      function failed() {
        videoStatus('error')
        finish(el.error || error)
      }
      var timer
      function request(direct) {
        clearTimeout(timer)
        timer = setTimeout(function () {
          if (el.paused) blocked()
          else success()
        }, 5000)
        if (direct) nativePlay.call(el).catch(blocked)
        else if (el.dispatchEvent(new Event('hppt-video-request', { composed: true, cancelable: true }))) blocked()
      }
      retries.set(el, cancel)
      el.addEventListener('playing', success)
      el.addEventListener('hppt-video-failed', blocked)
      el.addEventListener('error', failed)
      if (!manual && !retryVideo) blocked()
      else request(false)
    })
  }

  function retryBlocked(direct) {
    Array.from(blockedVideos.keys()).forEach(function (el) {
      var resume = blockedVideos.get(el)
      blockedVideos.delete(el)
      if (!el.isConnected || !el.paused) {
        if (!el.isConnected) cancelVideo(el)
        if (!blockedVideos.size) videoStatus('idle')
        return
      }
      if (resume) resume(direct)
      else if (direct) el.play().catch(function () {})
      else recoverVideo(el, domError('NotAllowedError', 'Playback blocked'), true).catch(function () {})
    })
  }

  // A genuine click inside a blocked frame is consumed before the deck's own
  // navigation handlers. The host restores its normal click shield on playback.
  window.addEventListener('click', function (event) {
    if (!event.isTrusted || !blockedVideos.size || !videoLive) return
    event.preventDefault()
    event.stopImmediatePropagation()
    retryBlocked(true)
  }, true)

  function playVideo(el, args) {
    cancelVideo(el)
    var epoch = videoEpoch
    var token = {}
    attempts.set(el, token)
    return nativePlay.apply(el, args).catch(function (error) {
      if (error.name !== 'NotAllowedError') {
        if (error.name === 'NotSupportedError' && epoch === videoEpoch && attempts.get(el) === token) videoStatus('error')
        throw error
      }
      // A first-slide script can run before the initial host configuration.
      return whenConfigured().then(function () {
        if (epoch !== videoEpoch || attempts.get(el) !== token) throw error
        return recoverVideo(el, error, false)
      })
    })
  }

  if (mediaState) {
    var nativePause = MediaProto.pause
    MediaProto.pause = function () {
      if (this instanceof HTMLVideoElement) {
        if (this.autoplay) handledAutoplay.add(this)
        var wasBlocked = blockedVideos.has(this)
        cancelVideo(this)
        if (wasBlocked && !blockedVideos.size) videoStatus('idle')
      }
      return nativePause.call(this)
    }
    document.addEventListener('loadedmetadata', function (event) {
      if (event.target instanceof HTMLVideoElement && event.target.autoplay) scheduleAutoplay()
    }, true)
    document.addEventListener('playing', function (event) {
      if (event.target instanceof HTMLVideoElement) {
        handledAutoplay.add(event.target)
        blockedVideos.delete(event.target)
        videoStatus(blockedVideos.size ? 'blocked' : 'playing')
      }
    }, true)
    var nativePlay = MediaProto.play
    MediaProto.play = function () {
      // A next-step preview must not decode a second movie in the background.
      if (preview) return Promise.resolve()
      var el = this
      var args = arguments
      noteSound()
      applyMedia(el)
      var pending = pendingSink.get(el)
      var start = function () {
        return el instanceof HTMLVideoElement ? playVideo(el, args) : nativePlay.apply(el, args)
      }
      return pending ? pending.then(start) : start()
    }
    // Decks never choose the output (spec §7.1): the host does.
    if (nativeMediaSink) {
      MediaProto.setSinkId = function () {
        return Promise.resolve()
      }
    }
    // Elements with the autoplay attribute start without play().
    document.addEventListener(
      'play',
      function (event) {
        if (event.target && event.target instanceof HTMLMediaElement) {
          if (preview) return event.target.pause()
          noteSound()
          applyMedia(event.target)
        }
      },
      true,
    )
    if (typeof MutationObserver === 'function') {
      new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var added = records[i].addedNodes
          for (var j = 0; j < added.length; j++) {
            var node = added[j]
            if (node.nodeType !== 1) continue
            if (node instanceof HTMLMediaElement) applyMedia(node)
            else if (node.querySelectorAll) {
              var inner = node.querySelectorAll('audio, video')
              for (var k = 0; k < inner.length; k++) applyMedia(inner[k])
            }
          }
        }
      }).observe(document, { childList: true, subtree: true })
    }
  }

  // Web Audio. A muted copy keeps its contexts suspended; the deck's own resume() and
  // suspend() calls are remembered and honoured once the host unmutes.
  var contexts = []
  var wantsRunning = typeof WeakMap === 'function' ? new WeakMap() : null
  if (NativeContext && wantsRunning) {
    var nativeResume = NativeContext.prototype.resume
    var nativeSuspend = NativeContext.prototype.suspend
    NativeContext.prototype.resume = function () {
      wantsRunning.set(this, true)
      noteSound()
      if (silenced()) return Promise.resolve()
      return nativeResume.call(this)
    }
    NativeContext.prototype.suspend = function () {
      wantsRunning.set(this, false)
      return nativeSuspend.call(this)
    }
    if (nativeContextSink) {
      NativeContext.prototype.setSinkId = function () {
        return Promise.resolve()
      }
    }
    var applyContext = function (ctx) {
      if (ctx.state === 'closed') return
      var target = sinkHere
      var routed =
        nativeContextSink && ctx.sinkId !== target
          ? Promise.resolve()
              .then(function () {
                return nativeContextSink.call(ctx, target)
              })
              .catch(function () {})
          : null
      if (silenced() || routed) nativeSuspend.call(ctx).catch(function () {})
      var resume = function () {
        if (!silenced() && wantsRunning.get(ctx) !== false && ctx.state !== 'closed') nativeResume.call(ctx).catch(function () {})
      }
      if (routed) routed.then(resume)
      else resume()
    }
    var HostedContext = function AudioContext() {
      var ctx = Reflect.construct(NativeContext, arguments, new.target || HostedContext)
      contexts.push(ctx)
      wantsRunning.set(ctx, true)
      noteSound()
      applyContext(ctx)
      return ctx
    }
    HostedContext.prototype = NativeContext.prototype
    try {
      Object.setPrototypeOf(HostedContext, Object.getPrototypeOf(NativeContext))
    } catch (e) {
      // Static inheritance is cosmetic.
    }
    if (window.AudioContext === NativeContext) window.AudioContext = HostedContext
    if (window.webkitAudioContext === NativeContext) window.webkitAudioContext = HostedContext
  }

  // Speech synthesis has no output choice; it only follows the mute.
  var speech = window.speechSynthesis
  if (speech && typeof speech.speak === 'function') {
    var nativeSpeak = speech.speak.bind(speech)
    try {
      speech.speak = function (utterance) {
        noteSound()
        if (!silenced()) nativeSpeak(utterance)
      }
    } catch (e) {
      // Read-only in some engines; muting then relies on cancel() below.
    }
  }

  function applyAll() {
    if (mediaState) allMedia().forEach(applyMedia)
    if (applyContext) contexts.forEach(applyContext)
    if (speech && silenced()) {
      try {
        speech.cancel()
      } catch (e) {
        // Nothing to stop.
      }
    }
  }

  var lastRoute = ''
  function reportRoute(status, detail) {
    var key = status + '|' + (detail || '')
    if (key === lastRoute) return
    lastRoute = key
    post({
      type: 'audio-route',
      status: status,
      detail: detail || '',
      setSinkId: !!nativeMediaSink,
      contextSinkId: !!nativeContextSink,
    })
  }

  function isRealDevice(d, kind) {
    return d && d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications'
  }

  function findDevice(list, kind, label, id) {
    var real = list.filter(function (d) {
      return isRealDevice(d, kind)
    })
    var match = null
    if (label) match = real.filter(function (d) { return d.label === label })[0] || null
    if (!match && id) match = real.filter(function (d) { return d.deviceId === id })[0] || null
    return {
      device: match,
      labelled: real.some(function (d) {
        return !!d.label
      }),
    }
  }

  /** Finds this frame's id for the chosen output. Resolves to the status reported to the host. */
  function resolveSink() {
    if (!sound.sinkId && !sound.sinkLabel) {
      sinkHere = ''
      return Promise.resolve('default')
    }
    if ((!nativeMediaSink && !nativeContextSink) || !nativeEnumerate) {
      sinkHere = ''
      return Promise.resolve('unsupported')
    }
    return nativeEnumerate()
      .then(function (list) {
        var found = findDevice(list || [], 'audiooutput', sound.sinkLabel, sound.sinkId)
        sinkHere = found.device ? found.device.deviceId : ''
        return found.device ? 'ok' : found.labelled ? 'missing' : 'hidden'
      })
      .catch(function () {
        sinkHere = ''
        return 'failed'
      })
  }

  function readConfig(m) {
    var str = function (v) {
      return typeof v === 'string' ? v.slice(0, MAX_ID) : ''
    }
    var volume = Number(m.volume)
    return {
      muted: m.muted !== false,
      volume: volume >= 0 && volume <= 1 ? volume : 1,
      sinkId: str(m.sinkId),
      sinkLabel: str(m.sinkLabel),
      mic: m.mic === 'allow' || m.mic === 'silent' ? m.mic : 'deny',
    }
  }

  function configureAudio(message) {
    // Keep a preloaded deck muted and its device requests pending until handoff.
    if (message.staging) return
    videoLive = message.videoLive === true && !message.preview
    videoOutput = videoLive && message.videoOutput === true
    retryVideo = videoLive && message.videoRetry === true
    scheduleAutoplay()
    var next = readConfig(message)
    var sinkChanged = !configured || next.sinkId !== sound.sinkId || next.sinkLabel !== sound.sinkLabel
    sound = next
    configured = true
    var waiters = configWaiters
    configWaiters = []
    waiters.forEach(function (fn) {
      fn()
    })
    if (!sinkChanged) return applyAll()
    var seq = ++routeSeq
    routing = true
    applyAll()
    resolveSink().then(function (status) {
      if (seq !== routeSeq) return
      routing = false
      reportRoute(status)
      applyAll()
    })
  }

  function whenConfigured() {
    if (configured) return Promise.resolve()
    return new Promise(function (resolve) {
      configWaiters.push(resolve)
      // A host that never answers gives no microphone.
      setTimeout(resolve, 3000)
    })
  }

  // Microphone. Decks call the standard API; the host decides which microphone they hear.
  function silentStream() {
    var ctx = new NativeContext()
    return ctx.createMediaStreamDestination().stream
  }

  // Only the host can capture. Reconstruct a standard MediaStream in the
  // sandbox, scheduling short blocks into a stream destination, never speakers.
  function openChosenMic() {
    return new Promise(function (resolve, reject) {
      var channel = new MessageChannel()
      var port = channel.port1
      var ctx = new NativeContext()
      var dest = ctx.createMediaStreamDestination()
      var track = dest.stream.getAudioTracks()[0]
      var next = 0
      var closed = false
      function close(reason) {
        if (closed) return
        closed = true
        clearTimeout(timeout)
        window.removeEventListener('pagehide', leave)
        port.postMessage('stop')
        port.close()
        track.stop()
        ctx.close().catch(function () {})
        reject(domError(reason, 'Microphone capture ended.'))
      }
      function leave() { close('AbortError') }
      var timeout = setTimeout(function () { close('NotReadableError') }, 30000)
      window.addEventListener('pagehide', leave)
      port.onmessage = function (event) {
        var data = event.data
        if (data.error) return close(data.error)
        if (track.readyState === 'ended') return leave()
        if (closed) return
        clearTimeout(timeout)
        // Bound latency if a busy deck falls behind, and rebuffer after a gap.
        var now = ctx.currentTime
        if (next > now + 0.15) return
        if (next < now || !next) next = now + 0.04
        var buffer = ctx.createBuffer(1, data.samples.length, data.rate)
        buffer.copyToChannel(data.samples, 0)
        var source = ctx.createBufferSource()
        source.buffer = buffer
        source.connect(dest)
        source.start(next)
        next += buffer.duration
        resolve(dest.stream)
      }
      if (ctx.state === 'suspended') nativeResume.call(ctx).catch(leave)
      host.postMessage({ hppt: 1, type: 'mic-open' }, '*', [channel.port2])
    })
  }

  function requestMicrophone(constraints) {
    constraints = constraints || {}
    post({ type: 'mic-request' })
    if (constraints.video) return Promise.reject(domError('NotAllowedError', 'Decks cannot use the camera.'))
    if (!constraints.audio) return Promise.reject(new TypeError('Only audio can be requested.'))
    return whenConfigured().then(function () {
      if (sound.mic === 'silent' && NativeContext) return silentStream()
      if (sound.mic !== 'allow' || !NativeContext) {
        throw domError('NotAllowedError', 'The microphone is not available to this deck.')
      }
      return openChosenMic().then(
        function (stream) {
          post({ type: 'mic', status: 'ok' })
          return stream
        },
        function (error) {
          post({ type: 'mic', status: error && error.name === 'NotFoundError' ? 'missing' : 'failed' })
          throw error
        },
      )
    })
  }

  // Some engines hide mediaDevices altogether for opaque origins.
  var DevicesProto = devices && Object.getPrototypeOf(devices)
  if (!devices) {
    try {
      DevicesProto = {}
      Object.defineProperty(navigator, 'mediaDevices', { value: DevicesProto })
    } catch (e) {
      DevicesProto = null
    }
  }
  if (DevicesProto) {
    var override = function (name, fn) {
      try {
        Object.defineProperty(DevicesProto, name, { configurable: true, writable: true, value: fn })
      } catch (e) {
        // Leave the native method in place.
      }
    }
    override('getUserMedia', function (constraints) {
      return requestMicrophone(constraints)
    })
    // One virtual microphone at most; outputs are never listed (spec §7.2).
    override('enumerateDevices', function () {
      return whenConfigured().then(function () {
        if (sound.mic === 'deny') return []
        var info = { deviceId: 'hppt-microphone', groupId: 'hppt', kind: 'audioinput', label: 'HPPT microphone' }
        info.toJSON = function () {
          return { deviceId: info.deviceId, groupId: info.groupId, kind: info.kind, label: info.label }
        }
        return [info]
      })
    })
    if (devices && typeof devices.selectAudioOutput === 'function') {
      override('selectAudioOutput', function () {
        return Promise.reject(domError('NotAllowedError', 'The player chooses the output.'))
      })
    }
  }
  // Older callback-style APIs go through the same checks.
  ;['getUserMedia', 'webkitGetUserMedia'].forEach(function (name) {
    if (typeof navigator[name] !== 'function') return
    try {
      navigator[name] = function (constraints, ok, fail) {
        requestMicrophone(constraints).then(ok, fail)
      }
    } catch (e) {
      // Read-only; ignore.
    }
  })

  // Tell the host what this engine can do; it answers with the sound settings for this copy.
  post({ type: 'audio-support', setSinkId: !!nativeMediaSink, contextSinkId: !!nativeContextSink })

  // Report what the sandbox blocked (network, frames…) so the host can tell the user.
  var blocked = {}
  var blockedCount = 0
  document.addEventListener('securitypolicyviolation', function (event) {
    var uri = String(event.blockedURI || '').slice(0, 300)
    if (!uri || blocked[uri] || blockedCount >= 20) return
    blocked[uri] = true
    blockedCount++
    post({ type: 'blocked', uri: uri, directive: String(event.effectiveDirective || '').slice(0, 40) })
  })

  var errorCount = 0
  window.addEventListener('error', function (event) {
    if (errorCount++ >= 10) return
    post({ type: 'error', message: String(event.message || 'Script error').slice(0, 300) })
  })

  window.addEventListener('load', function () {
    loadedAt = Date.now()
  })
  function start() {
    scheduleAutoplay()
    reportViewport()
    poll()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
