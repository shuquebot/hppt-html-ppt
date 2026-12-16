/*! hppt-runtime v1 · https://hppt.dev
MIT License

Copyright (c) 2026 HPPT contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// Reference implementation of the HPPT deck protocol v1.
//
// Authors write declarative markup:
//   <section class="hppt-slide" data-title="...">   one slide
//     <p class="hppt-step">...</p>                  revealed one step at a time
//     <aside class="hppt-note">...</aside>          speaker notes (never shown)
//   </section>
// Optionally wrap all slides in <div class="hppt-stage"> to get a fixed
// 1920x1080 canvas that is scaled to fit the window.
//
// This script builds window.hppt, handles keyboard navigation when the deck is
// opened directly in a browser, and supports #hppt=<step> deep links.
// Paste it unmodified at the end of <body>.
(function () {
  'use strict'
  if (window.hppt) return // never install twice

  var W = 1920
  var H = 1080
  var slides = Array.prototype.slice.call(document.querySelectorAll('.hppt-slide'))
  var plan = [] // one entry per step: { slide, page, groups, title, note }
  var current = -1

  slides.forEach(function (slide, p) {
    // Group reveal elements: same data-step value = revealed together.
    var groups = []
    var byKey = {}
    Array.prototype.forEach.call(slide.querySelectorAll('.hppt-step'), function (el, i) {
      var key = el.getAttribute('data-step') || 'auto' + i
      if (!(key in byKey)) {
        byKey[key] = groups.length
        groups.push([])
      }
      groups[byKey[key]].push(el)
    })
    var heading = slide.querySelector('h1,h2,h3')
    var title = (slide.getAttribute('data-title') || (heading ? heading.textContent : '') || '').trim()
    var noteEl = slide.querySelector('.hppt-note')
    var note = noteEl ? noteEl.textContent.trim() : ''
    for (var g = 0; g <= groups.length; g++) {
      plan.push({
        slide: slide,
        page: p + 1,
        shown: groups.slice(0, g),
        title: g === 0 ? title : title + ' (' + (g + 1) + ')',
        note: g === 0 ? note : '',
      })
    }
  })
  if (!plan.length) return // nothing to drive; hosts will treat the page as a single slide

  function clamp(i) {
    i = Math.floor(Number(i) || 0)
    return Math.max(0, Math.min(plan.length - 1, i))
  }

  function goto(index) {
    var i = clamp(index)
    var from = current
    var step = plan[i]
    current = i
    // Jumps and backward moves snap into place; only a single forward step animates.
    document.documentElement.classList.toggle('hppt-jump', !(from >= 0 && i === from + 1))
    // Every slide gets a state derived only from i, so the result never depends
    // on history: earlier slides are fully revealed, later slides are reset.
    slides.forEach(function (s, p) {
      s.classList.toggle('hppt-active', s === step.slide)
      var revealAll = p + 1 < step.page
      Array.prototype.forEach.call(s.querySelectorAll('.hppt-step'), function (el) {
        el.classList.toggle('hppt-shown', revealAll)
      })
    })
    step.shown.forEach(function (group) {
      group.forEach(function (el) {
        el.classList.add('hppt-shown')
      })
    })
    try {
      history.replaceState(null, '', '#hppt=' + i)
    } catch (e) {
      // Sandboxed or file:// contexts may refuse; the hash is only a convenience.
    }
    var event
    try {
      event = new CustomEvent('hppt:step', { detail: { index: i, page: step.page, from: from } })
    } catch (e) {
      event = document.createEvent('CustomEvent')
      event.initCustomEvent('hppt:step', false, false, { index: i, page: step.page, from: from })
    }
    window.dispatchEvent(event)
    return new Promise(function (resolve) {
      setTimeout(resolve, 450)
    })
  }

  window.hppt = {
    version: 1,
    title: document.title,
    steps: plan.map(function (s) {
      var out = { title: s.title, page: s.page }
      if (s.note) out.note = s.note
      return out
    }),
    goto: goto,
  }

  // Keyboard navigation for standalone viewing. Hosts never focus the deck, so
  // this does not interfere when the deck is played inside a player.
  var keys = {
    ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, Enter: 1,
    ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1,
  }
  window.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
    var t = e.target
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
    if (e.key in keys) goto(current + keys[e.key])
    else if (e.key === 'Home') goto(0)
    else if (e.key === 'End') goto(plan.length - 1)
    else return
    e.preventDefault()
  })

  // Scale the optional fixed canvas to fit the window, centered (letterboxed).
  var stage = document.querySelector('.hppt-stage')
  function fit() {
    if (!stage) return
    var k = Math.min(window.innerWidth / W, window.innerHeight / H)
    stage.style.position = 'absolute'
    stage.style.width = W + 'px'
    stage.style.height = H + 'px'
    stage.style.left = (window.innerWidth - W * k) / 2 + 'px'
    stage.style.top = (window.innerHeight - H * k) / 2 + 'px'
    stage.style.transformOrigin = '0 0'
    stage.style.transform = 'scale(' + k + ')'
  }
  window.addEventListener('resize', fit)
  fit()

  var match = /#hppt=(\d+)/.exec(location.hash)
  goto(match ? Number(match[1]) : 0)
})()
