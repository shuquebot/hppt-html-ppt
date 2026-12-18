English | [简体中文](protocol.zh-CN.md)

# Protocol reference

A condensed version of the HPPT deck protocol and package format, version 1, for deck authors. The full specification is `spec/hppt-v1.md` in the HPPT repository (https://www.hppt.dev).

## 1. The protocol object

```ts
window.hppt = {
  version: 1,                       // optional; missing means 1
  steps: 12,                        // or [{ title, note, page }, ...]; 1–2000 entries
  goto(index) { /* show step index in its final state; may return a Promise */ },
  title: 'Deck title',              // optional; default document.title
  minutes: 12,                      // optional; default countdown in the host
  permissions: ['microphone'],      // optional; only "microphone" exists
}
```

- `steps[i].title` is shown in the presenter's step list (hosts truncate to 80 characters); `note` is the speaker note (plain text, line breaks allowed, truncated to 4000); `page` is the 1-based page this step belongs to.
- Define the object before the window `load` event, in a synchronous script or on `DOMContentLoaded`.
- Show step 0 before the first `goto` call.
- `goto(i)` must reach any step from any step, and the picture must depend only on `i`. Calling it twice gives the same picture.
- A single forward step may animate (800 ms or less). Jumps and backward moves should snap into place. If `goto` returns a Promise, resolve it when the transition ends; hosts stop waiting after 5 seconds.
- Never change the step on your own. Looping background animation is allowed.
- Keyboard handling for direct browser viewing must also go through `goto`. Hosts never give the deck keyboard focus.
- Titles and notes are always displayed as plain text. Do not put HTML in them.

## 2. Reference runtime markup

The runtime (`assets/hppt-runtime.js`) builds `window.hppt` from markup. Inline it unmodified at the end of `<body>`.

```html
<section class="hppt-slide" data-title="Why now">
  <h1>Why now</h1>
  <p class="hppt-step">Costs fell tenfold</p>
  <p class="hppt-step" data-step="pair">Revealed together…</p>
  <p class="hppt-step" data-step="pair">…with this one</p>
  <aside class="hppt-note">Pause and ask the room.</aside>
</section>
```

- Each `.hppt-slide` is one page and contributes one step, plus one step per reveal group.
- `.hppt-step` elements are revealed in document order; the same `data-step` value forms one group, revealed at the position of its first element.
- The first `.hppt-note` in a slide becomes the note of that slide's first step.
- A slide's title is `data-title`, else the text of its first `h1`–`h3`.

| Set by the runtime | On | Meaning |
|---|---|---|
| `hppt-active` | current `.hppt-slide` | Show this slide. |
| `hppt-shown` | revealed `.hppt-step` | Show this element. Earlier slides have all steps shown, later slides none. |
| `hppt-jump` | `<html>` | The last move was not a single step forward: disable transitions. |
| `hppt:step` event | `window` | `detail = { index, page, from }`. Draw the final state for `index`. |

The runtime also handles → ↓ PageDown Space Enter (forward), ← ↑ PageUp Backspace (back), Home and End, and the `#hppt=N` deep link that opens step N (useful for screenshots).

Minimum CSS that every runtime deck needs:

```css
.hppt-slide { position: fixed; inset: 0; opacity: 0; visibility: hidden; transition: opacity .5s; }
.hppt-slide.hppt-active { opacity: 1; visibility: visible; }
.hppt-step { opacity: 0; transition: opacity .5s, transform .5s; }
.hppt-step.hppt-shown { opacity: 1; }
.hppt-note { display: none; }
.hppt-jump .hppt-slide, .hppt-jump .hppt-step { transition: none; }
```

Driving a canvas or chart deterministically:

```js
addEventListener('hppt:step', function (e) {
  var i = e.detail.index
  drawChart(i >= 4 ? 'all-series' : 'first-series') // depends only on i, never on history
})
```

## 3. Viewport

- **Responsive (default).** Hosts give the deck the whole presentation screen at its own size and aspect ratio. Lay out with `vw`, `vh`, `%`, `min()`, `clamp()` or a unit such as `--u: min(1vw, 1.7778vh)`. Check 4:3, 16:9, 16:10 and 21:9.
- **Fixed canvas (only on request).** Add `<meta name="hppt-viewport" content="width=1920, height=1080">` (320 × 240 to 7680 × 4320). Hosts render exactly that size and scale it uniformly with black bars. With the runtime, wrap the slides in `<div class="hppt-stage">`, which is a 1920 × 1080 canvas scaled to fit the window; use 1920 × 1080 in the meta tag to match.

## 4. Sandbox and offline rules

Hosts run the deck in `<iframe sandbox="allow-scripts">` without same-origin access, under this policy:

```
default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:;
style-src 'unsafe-inline' data: blob:; img-src data: blob:; media-src data: blob:;
font-src data: blob:; connect-src data: blob:; worker-src blob: data:;
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

This is the base policy. HPPT 0.2.0+ resolves static relative paths when importing project ZIPs and permits each deck to load its own images and media. Keep source assets separate. Avoid network access, frames, plugins, dialogs, downloads, forms and persistent storage.

## 5. Media and microphone

- Use `<audio>`, `<video>` and Web Audio normally. The host chooses the output device: never call `setSinkId` or enumerate output devices.
- Make no sound before step 0 is shown. Start and stop sound from `goto` (or `hppt:step`) of the step that needs it, so jumps stay deterministic.
- Hosts may mute or pause the deck at any time (blackout, previews). Decks need not handle this.

Microphone use must be declared and must degrade gracefully:

```js
window.hppt.permissions = ['microphone'] // with the runtime: set it right after the runtime script
navigator.mediaDevices.getUserMedia({ audio: true })
  .then(function (stream) { /* visualize or record */ })
  .catch(function () { /* show a static fallback; the deck must still work */ })
```

- Declare `"microphone"` in `window.hppt.permissions` (or in the package manifest's `permissions`).
- Audio only. Camera requests are always rejected.
- `getUserMedia` may reject or return a silent track (previews, checks, unplugged microphone).
- Do not choose a device: `enumerateDevices` returns one virtual device; the user picks the real microphone in the host.

## 6. Separate media and legacy packages

Import the project ZIP with `index.html` at its root and relative media references. Save a regular `.hppt` in HPPT. Separate media go under `assets/` in `hppt/2`. The playback protocol stays at v1.

### Legacy hppt/1 only

A ZIP file with exactly these entries, in this order: `manifest.json` (first), `index.html`, optional `cover.png` (1280 × 720). Stored or Deflate only. `scripts/pack.py` writes it.

| Manifest field | Notes |
|---|---|
| `format` | `hppt/1` |
| `protocol` | `1` |
| `title` | Required, at most 120 characters. |
| `entry` | `index.html` |
| `files` | Size in bytes and lowercase hex SHA-256 of every file except the manifest. |
| `lang` | BCP 47 tag, for example `en`, `zh-CN`. |
| `steps`, `pages`, `outline` | Static counts; the run-time value wins if they differ. |
| `media` | `{ "audio": bool, "video": bool }` |
| `permissions` | `[]` or `["microphone"]` |
| `viewport` | Only for a fixed canvas: `{ "width": 1920, "height": 1080 }`. |
| `minutes`, `fonts`, `aspect`, `created`, `generator`, `author` | Optional. `fonts` lists embedded fonts with their licenses. |

Limits: `index.html` 16 MiB; package and total uncompressed size 24 MiB; compression ratio at most 100:1; manifest 256 KiB; 3 entries; 2000 steps. Speaker notes are not stored in the manifest; the deck is the single source of truth.
