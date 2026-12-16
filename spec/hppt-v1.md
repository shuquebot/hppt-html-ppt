English | [简体中文](hppt-v1.zh-CN.md)

# HPPT Deck Protocol and `.hppt` Package Format — Version 1

> See the [v2 container draft](hppt-v2.md) for separate media in HPPT 0.2.0 and later.

- **Status:** Draft
- **License:** MIT (see [License](#11-license))
- **Home:** https://www.hppt.dev

HPPT lets anyone make a presentation as a single HTML file — by hand or with an AI assistant — and play it reliably: in an ordinary browser with the arrow keys, or in an HPPT player with a presenter view, speaker notes, a timer and a second screen.

This document defines two things:

1. **The deck protocol** — a tiny JavaScript object (`window.hppt`) that tells a player how many steps a deck has and how to show any of them.
2. **The `.hppt` package** — a ZIP file that carries one deck plus a manifest and checksums.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be interpreted as described in RFC 2119.

---

## 1. Terms

| Term | Meaning |
|---|---|
| Deck | A self-contained HTML document that presents slides. |
| Step | The smallest unit of navigation. A step can be a whole slide or one reveal within a slide. Steps are numbered from 0. |
| Page | A slide as the audience perceives it. A page MAY span several steps. |
| Host | Software that plays a deck: an HPPT player, a browser extension, a conference tool, etc. |
| Runtime | The optional reference script, `hppt-runtime.js`, that implements the protocol from declarative markup. |

---

## 2. The deck protocol (`window.hppt`, version 1)

### 2.1 Shape

```ts
interface HpptDeck {
  /** Protocol version. Decks written against this document use 1. Missing means 1. */
  version?: 1
  /** Required. Either the number of steps, or one entry per step. 1–2000 steps. */
  steps: number | Array<{
    title?: string   // Shown in the presenter's step list. Hosts truncate to 80 characters.
    note?: string    // Speaker notes as plain text; line breaks allowed. Hosts truncate to 4000 characters.
    page?: number    // 1-based page this step belongs to. Missing means "each step is its own page".
  }>
  /** Required. Show step `index` (0-based) in its final state. May return a Promise that resolves when the step is on screen. */
  goto(index: number): void | Promise<void>
  /** Optional. Deck title. Missing means document.title. */
  title?: string
  /** Optional. Suggested talk length in minutes; hosts use it as the default countdown. */
  minutes?: number
  /** Optional. Capabilities the deck needs. Version 1 defines only "microphone" (see §7). */
  permissions?: string[]
}
```

### 2.2 Rules

1. **Timing.** A deck MUST define `window.hppt` before the window `load` event (in a synchronous script or on `DOMContentLoaded`). Hosts wait at most about 4 seconds after `load`, then fall back to other detection methods.
2. **Determinism.** `goto(i)` MUST be able to go from any step to any step — forward, backward, or skipping several — and the resulting picture MUST depend only on `i`. Calling `goto(i)` twice MUST produce the same picture.
3. **Initial state.** Before the first `goto` call, the deck MUST show step 0.
4. **No self-advancing.** A deck MUST NOT change the current step on its own (timers, `animationend`, autoplay). Looping background animation and video are fine as long as the current step does not change.
5. **Animation.** Moving from step `i` to `i + 1` MAY animate (800 ms or less is recommended). Jumps and backward moves SHOULD snap into place. If `goto` returns a Promise, it SHOULD resolve when the transition ends; hosts treat a Promise that takes more than 5 seconds as resolved.
6. **Offline.** A deck MUST NOT load anything from the network: no CDNs, web fonts, APIs or analytics. Hosts block network access, and blocked URLs are reported to the user.
7. **No persistent storage.** A deck MUST NOT rely on `localStorage`, `IndexedDB` or cookies. Inside a host these are in-memory stand-ins at best.
8. **Keyboard.** A deck SHOULD navigate with the keyboard when opened directly in a browser: → ↓ Space PageDown to go forward, ← ↑ PageUp to go back. Those handlers MUST also go through `goto`. Hosts never give keyboard focus to a deck, so this does not conflict with the host's own controls.
9. **Viewport.** By default a deck is **responsive**: hosts give it the whole presentation screen, at the screen's own size and aspect ratio, and the deck lays itself out (relative units such as `vw`, `vh`, `%`, or a self-scaling stage like the runtime's `.hppt-stage`). Decks SHOULD look right on any aspect ratio from 4:3 to 21:9. A deck designed for one fixed canvas declares it with `<meta name="hppt-viewport" content="width=1920, height=1080">` in its `<head>` (or `viewport` in the manifest, §4.2); hosts then render it at exactly that size and scale it uniformly with letterboxing. Width and height are CSS pixels between 320 × 240 and 7680 × 4320.
10. **Plain-text notes.** Hosts render `title` and `note` as plain text, never as HTML.

### 2.3 Versioning

- Missing `version` and `version: 1` both mean version 1.
- If `version` is greater than the highest version a host knows, the host SHOULD still try `steps` and `goto` as defined here and tell the user that a newer player may be needed.
- Future versions only add optional fields. An incompatible change would use a new global name (for example `window.hppt2`), so version-1 decks keep working forever.

### 2.4 Host requirements

- Run the deck in an `<iframe sandbox="allow-scripts">` **without** `allow-same-origin`, under the content security policy in §6.
- Treat everything the deck reports as untrusted: validate types, truncate strings, and display text as plain text only.
- Never give keyboard focus to the deck; the host drives navigation (keyboard, presentation clicker, remote).
- Give a responsive deck the full presentation screen. Previews of the same deck (for example in a presenter view) MUST be rendered at the audience screen's size and scaled down, so a responsive deck never switches layout in a small preview.
- Detection order: `window.hppt` → `window.huique` (an earlier name for the same object, accepted for compatibility) → other known frameworks such as reveal.js → scroll-snap decks → simulated key presses → single page.

---

## 3. Reference runtime: `hppt-runtime.js`

Writing a deterministic `goto` by hand is easy to get subtly wrong, especially going backward. The reference runtime (MIT, about 150 lines, no dependencies) builds `window.hppt` from declarative markup. Authors and AI assistants SHOULD paste it unmodified at the end of `<body>`.

### 3.1 Markup

```html
<div class="hppt-stage">                              <!-- optional fixed 1920x1080 canvas -->
  <section class="hppt-slide" data-title="Why now">  <!-- one slide (page) -->
    <h1>Why now</h1>
    <p class="hppt-step">Costs fell tenfold</p>       <!-- revealed at the next step -->
    <p class="hppt-step">Everyone has an assistant</p>
    <aside class="hppt-note">Pause and ask the room.</aside>  <!-- speaker notes, never shown -->
  </section>
</div>
```

- Each `.hppt-slide` is one page. It contributes one step, plus one more step per reveal group.
- Each `.hppt-step` element is revealed in document order. Elements that share the same `data-step` value are revealed together, at the position of the first one.
- The first `.hppt-note` in a slide becomes the note of that slide's first step.
- A slide's title is `data-title`, or else the text of its first `h1`–`h3`.

### 3.2 Classes and events set by the runtime

| Name | Set on | Meaning |
|---|---|---|
| `hppt-active` | the current `.hppt-slide` | Show this slide. |
| `hppt-shown` | revealed `.hppt-step` elements | Show this element. Earlier slides have all their steps shown; later slides have none. |
| `hppt-jump` | `<html>` | The last move was not a single step forward: disable transitions so the step snaps into place. |
| `hppt:step` event | `window` | `detail = { index, page, from }`. Use it to drive canvas, charts or WebGL, always drawing the final state for `index`. |

Because the runtime only toggles classes, all visual design lives in the deck's own CSS.

### 3.3 Other behavior

- Keyboard: → ↓ PageDown Space Enter go forward; ← ↑ PageUp Backspace go back; Home and End go to the first and last step. Keys are ignored while typing in form fields.
- `#hppt=5` in the URL opens step 5. This is useful for screenshots in headless browsers. The hash is kept up to date when the browser allows it.
- If `.hppt-stage` exists, it is scaled to fit the window and centered, with letterboxing.

---

## 4. The `.hppt` package (`hppt/1`)

### 4.1 Layout

A `.hppt` file is a ZIP archive. Entries MUST use the Stored or Deflate method.

```
talk.hppt
├── manifest.json   required; MUST be the first entry
├── index.html      required; the self-contained deck
└── cover.png       optional; 1280 × 720 preview image
```

Version 1 allows **exactly these file names** and nothing else. Everything the deck needs — styles, scripts, images, fonts, audio, video — MUST be inlined into `index.html` (for example as `data:` URLs).

### 4.2 `manifest.json`

```json
{
  "format": "hppt/1",
  "protocol": 1,
  "title": "Why now",
  "lang": "en",
  "aspect": "16:9",
  "entry": "index.html",
  "steps": 6,
  "pages": 3,
  "outline": ["Why now", "Two shifts", "Thank you"],
  "minutes": 12,
  "media": { "audio": false, "video": true },
  "permissions": [],
  "fonts": [{ "family": "Inter", "license": "OFL-1.1", "embedded": true, "subset": true }],
  "created": "2026-12-16T09:30:00Z",
  "generator": { "name": "hppt-skill", "version": "1.0.0" },
  "files": {
    "index.html": { "bytes": 482113, "sha256": "9f2c…" },
    "cover.png": { "bytes": 83021, "sha256": "11ab…" }
  }
}
```

| Field | Required | Description |
|---|---|---|
| `format` | yes | Always `hppt/1`. |
| `protocol` | yes | The `window.hppt` version the deck implements. |
| `title` | yes | At most 120 characters. |
| `entry` | yes | Always `index.html` in version 1. |
| `files` | yes | Every file except the manifest itself, with its size in bytes and lowercase hex SHA-256. |
| `lang` | recommended | BCP 47 language tag of the deck content, such as `en`, `zh-CN` or `ja`. |
| `steps`, `pages`, `outline` | recommended | Statically counted by the packer, so hosts can list a deck without running it. If they disagree with what the deck reports at run time, the run-time value wins and the host warns. |
| `media` | recommended | Whether the deck contains audio and/or video. Hosts use it to bring audio output settings forward. |
| `permissions` | optional | Only `"microphone"` is defined (§7). |
| `viewport` | optional | `{ "width": 1920, "height": 1080 }` for a deck designed for one fixed canvas (§2.2 rule 9). Missing means responsive. The manifest value wins over the deck's `<meta name="hppt-viewport">`. |
| `aspect`, `minutes`, `fonts`, `created`, `generator`, `author` | optional | `aspect` is informational only. `fonts` lists embedded fonts and their licenses. |

Speaker notes are **not** stored in the manifest. The deck's `window.hppt.steps[].note` is the single source of truth.

### 4.3 Limits (enforced by hosts)

| Item | Limit |
|---|---|
| `index.html` | 16 MiB |
| Whole `.hppt` file | 24 MiB |
| Total uncompressed size | 24 MiB, with a compression ratio of at most 100:1 |
| `manifest.json` | 256 KiB |
| Entries | 3 |
| Steps | 2000 |

### 4.4 Integrity

1. Read the ZIP central directory and check entry names, declared sizes and compression methods. Reject symbolic links, absolute paths and `..`.
2. Parse `manifest.json`. If `format` is not `hppt/1`, refuse with a clear message.
3. Stream-decompress each file. Its size and SHA-256 MUST match `files`; otherwise refuse to open it ("the file is damaged or was modified").
4. Checksums prove that the package is internally consistent. They do **not** prove who made it. Signing is out of scope for version 1.

### 4.5 Fonts

- Prefer system font stacks that cover Latin and CJK scripts, such as `system-ui, -apple-system, "Segoe UI", "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`.
- Embed only fonts whose license allows redistribution (for example the SIL Open Font License), subset them, and declare them in `fonts`.
- Packers SHOULD warn when a deck embeds a font that is not declared. Hosts SHOULD show embedded fonts and their licenses in the deck's information panel. This is a reminder, not legal advice.

### 4.6 Compatibility

- A change of the major version (`hppt/2`) means older hosts cannot open the package safely. They MUST refuse it and suggest upgrading.
- New optional fields do not change the version. Parsers MUST ignore unknown fields.
- Hosts MUST always be able to open `hppt/1`.

### 4.7 Encrypted packages (`hppt-encrypted/1`)

A deck can be protected with a password. The encrypted package is still a ZIP file with the `.hppt` extension, but its format is different, so hosts that do not support encryption report that a newer version is needed instead of misreading it.

```
talk.hppt
├── manifest.json   required; MUST be the first entry; reveals nothing about the deck
└── payload.bin     required; the encrypted bytes of a complete hppt/1 package
```

```json
{
  "format": "hppt-encrypted/1",
  "encryption": {
    "cipher": "AES-256-GCM",
    "nonce": "<24 hex digits>",
    "kdf": { "name": "argon2id", "memory_kib": 65536, "iterations": 3, "parallelism": 1, "salt": "<32 hex digits>" }
  },
  "files": { "payload.bin": { "bytes": 123456, "sha256": "…" } }
}
```

1. The key is 32 bytes derived from the UTF-8 password with Argon2id (version 0x13) using the given parameters and a random 16-byte salt.
2. `payload.bin` is the AES-256-GCM encryption of a complete `hppt/1` package (§4.1–4.4), with a random 12-byte nonce, the 16-byte tag appended, and the ASCII string `hppt-encrypted/1` as associated data.
3. Hosts MUST check the size and SHA-256 of `payload.bin` before decrypting, MUST reject KDF parameters above 262144 KiB of memory, 10 iterations or 4 lanes, and MUST treat a failed tag check as a wrong password. The decrypted package is then verified exactly like any other `hppt/1` package, with the same limits.
4. The manifest of an encrypted package carries no title, cover, outline or notes. Hosts never store the password; they keep decrypted content in memory only.
5. Writers MUST generate a fresh salt and nonce for every export. There is no way to recover a forgotten password.

---

## 5. Other inputs a host MAY accept

| Input | Handling |
|---|---|
| A single `.html` file | Check and play it as a deck. Hosts MAY offer to package it as `.hppt`. |
| A `.zip` with HTML and assets | Pick the entry (`index.html`, else the only `.html`, else ask the user), inline relative resources into one document, then check it. Missing files and size limits are reported to the user. |
| A `.hppt` with another `format` | Refuse it and say that it is not a single HPPT deck. |

---

## 6. Sandbox policy

Hosts apply this content security policy to the deck document:

```
default-src 'none';
script-src 'unsafe-inline' 'unsafe-eval' blob: data:;
style-src 'unsafe-inline' data: blob:;
img-src data: blob:; media-src data: blob:; font-src data: blob:;
connect-src data: blob:; worker-src blob: data:;
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

The iframe gets no `allow-same-origin`, `allow-popups`, `allow-top-navigation`, `allow-downloads` or `allow-modals`, and an empty `allow` attribute except as described in §7.

---

## 7. Media and microphone

### 7.1 Audio and video

- Use `<audio>`, `<video>` and Web Audio normally. **The host chooses the output device.** A deck MUST NOT call `setSinkId` or enumerate output devices.
- Do not make sound before step 0 is shown. Start background audio from the `goto` of a specific step and stop it when leaving that step if needed, so that jumps stay deterministic.
- Hosts MAY mute or pause a deck at any time, for example during a blackout, in preview panes, or when the output device disconnects. Decks need not handle this.

### 7.2 Microphone

Decks use the standard API:

```js
navigator.mediaDevices.getUserMedia({ audio: true })
  .then(function (stream) {
    var ctx = new AudioContext()
    var analyser = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(analyser)
    // Visualize with analyser.getByteFrequencyData(...), or record and play back.
  })
  .catch(function () {
    // No permission or no microphone: show a static fallback. The deck must still work.
  })
```

1. **Declare it.** List `"microphone"` in the manifest's `permissions`, or in `window.hppt.permissions` for a bare `.html` file.
2. **Audio only.** Requests for video (camera) are always rejected.
3. **Work without it.** `getUserMedia` may reject with `NotAllowedError`, or return a silent track (during checks, in previews, or after a microphone is unplugged). The deck MUST remain fully presentable.
4. **Don't choose a device.** `enumerateDevices` returns a single virtual device. The user picks the real microphone in the host.

### 7.3 Host requirements for the microphone

> Implementation note for the desktop preview. The host WebView captures the selected input and streams it to the audience frame. Direct OS-level capture remains a draft requirement.

- Hosts provide `getUserMedia` and `enumerateDevices` inside the sandbox themselves. The host captures the **microphone the user selected** natively and streams it into the sandbox as a standard `MediaStream`. Hosts MUST NOT change the operating system's default input device.
- Real audio is provided only if the deck declared the permission and the user confirmed it before the presentation started. If a deck calls `getUserMedia` without declaring it, hosts SHOULD ask the user before presenting and tell the author to add the declaration.
- Only the audience copy of the deck receives real audio. Previews and checks receive a silent track.
- Capture stops when the presentation ends.

---

## 8. Minimal example (without the runtime)

Three pages and four steps. Double-click to play in a browser; an HPPT player detects it through `window.hppt`.

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Minimal example</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  #stage { position: absolute; left: 50%; top: 50%; width: 1920px; height: 1080px;
    transform-origin: 0 0; background: #f6f3ec; color: #1b1b1b;
    font: 56px/1.4 system-ui, -apple-system, "Segoe UI", Arial, sans-serif; }
  .slide { position: absolute; inset: 0; padding: 140px 160px; box-sizing: border-box; display: none; }
  .slide.on { display: block; }
  h1 { font-size: 112px; margin: 0 0 48px; }
  .item { opacity: 0; transform: translateY(24px); transition: .4s; }
  .item.on { opacity: 1; transform: none; }
</style>
</head>
<body>
<div id="stage">
  <section class="slide"><h1>Minimal example</h1><p>Press → to continue</p></section>
  <section class="slide"><h1>Two things</h1><p class="item">The protocol is tiny</p></section>
  <section class="slide"><h1>Thank you</h1></section>
</div>
<script>
(function () {
  var slides = document.querySelectorAll('.slide')
  var item = document.querySelector('.item')
  var current = 0
  // Four steps: cover / page 2 without the item / page 2 with the item / closing page.
  var plan = [[0, false], [1, false], [1, true], [2, false]]

  function goto(i) {
    i = Math.max(0, Math.min(plan.length - 1, i))
    current = i
    slides.forEach(function (s, k) { s.classList.toggle('on', k === plan[i][0]) })
    item.classList.toggle('on', plan[i][1])
  }

  window.hppt = {
    version: 1,
    title: 'Minimal example',
    steps: [
      { title: 'Cover', note: 'Introduce yourself, 30 seconds.', page: 1 },
      { title: 'Two things', page: 2 },
      { title: 'Two things (2)', note: 'Stress "tiny".', page: 2 },
      { title: 'Thank you', page: 3 }
    ],
    goto: goto
  }

  // Keyboard navigation when opened directly in a browser.
  addEventListener('keydown', function (e) {
    var d = { ArrowRight: 1, ArrowDown: 1, ' ': 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key]
    if (d) { e.preventDefault(); goto(current + d) }
  })

  // Scale the 1920x1080 canvas to fit the window, centered.
  function fit() {
    var k = Math.min(innerWidth / 1920, innerHeight / 1080)
    document.getElementById('stage').style.transform = 'scale(' + k + ') translate(-50%, -50%)'
  }
  addEventListener('resize', fit)
  fit()
  goto(0)
})()
</script>
</body>
</html>
```

Matching `manifest.json`:

```json
{
  "format": "hppt/1",
  "protocol": 1,
  "title": "Minimal example",
  "lang": "en",
  "entry": "index.html",
  "steps": 4,
  "pages": 3,
  "files": { "index.html": { "bytes": 0, "sha256": "filled in by the packer" } }
}
```

A fuller example built with the runtime is available as `runtime/example.html`.

---

## 9. Security considerations

- A deck is untrusted code. Its safety rests on the sandbox and the policy in §6, not on the deck behaving well.
- Checksums detect damage, not malicious authors. Hosts SHOULD show a deck's cover and information before going full screen, and SHOULD list any network requests that were blocked.
- Hosts MUST require both a declaration and user consent before supplying microphone audio. Restrict network and storage access and explain the risks of running third-party scripts.

---

## 10. Changes

- Draft 1 (2026-12): initial version.

---

## 11. License

This specification, the reference runtime and the example code are released under the MIT License.

```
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
```
