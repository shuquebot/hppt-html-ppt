---
name: hppt
description: Make presentations as a single self-contained, offline HTML file that plays in any browser with the arrow keys and in HPPT players (presenter view, speaker notes, second screen), and optionally pack it as a .hppt package. Use when the user asks for slides, a deck, a presentation, a keynote-style talk, a pitch, a lecture or class deck, or mentions HPPT, .hppt or hppt.dev, or wants an existing HTML deck fixed so it plays reliably offline.
license: MIT
metadata:
  version: "1.0.0"
  protocol: "window.hppt v1"
  format: "hppt/1"
  homepage: "https://www.hppt.dev"
---
English | [简体中文](SKILL.zh-CN.md)

# HPPT decks

You produce a presentation as **one HTML file** that works with no network, plus an optional `.hppt` package. The deck implements the HPPT deck protocol (`window.hppt`) through the bundled reference runtime, so it plays in a browser and in an HPPT player with steps, speaker notes and a presenter view.

Files in this skill (paths relative to this file):

| Path | Use |
|---|---|
| `assets/template.html` | Responsive starter deck with the runtime already inlined. Start every deck from it. |
| `assets/hppt-runtime.js` | Reference runtime. Inline it unmodified. |
| `scripts/check.py` | Static self-check. Python 3.9+, standard library only. |
| `scripts/pack.py` | Builds the `.hppt` package (runs the check first). |
| `references/protocol.md` | Protocol, markup, media and microphone rules. Read when going beyond the template. |
| `references/design.md` | Visual rules, layouts and the anti-patterns list. Read before designing. |
| `references/checklist.md` | Final review checklist. Read before delivering. |

## Deliverables

1. `<name>.html` — a single self-contained file. Double-click to present in a browser (→ / ← / Space).
2. `<name>.hppt` — when the user wants a package or uses an HPPT player, built with `scripts/pack.py`.
3. A short handover note: page and step count, expected length, fonts used, and anything you could not verify (for example "not visually checked").

Write the deck in the language of the user's material, not in the language of this skill.

## Workflow

Follow the steps in order. Do not skip the self-check.

### 1. Gather content

Ask only what is missing, in one message: who the audience is, how long the talk is, and the one sentence the audience should remember. Use the user's own material and facts; never invent numbers, quotes or sources. Mark placeholders clearly when content is missing.

### 2. Outline

Write one line per page: `Title — what the audience gets from this page`, and mark which pages reveal items step by step. Aim for roughly one page per minute. Show the outline and wait for approval, unless the user asked you to go straight to the deck.

### 3. Design

Read `references/design.md`. Choose one direction that fits the content and audience (the template's restrained default is a good start), one accent color, and a dark or light theme for the room. Tell the user in one sentence what you chose and why.

### 4. Build

Copy `assets/template.html` and replace its content. Rules:

- One `<section class="hppt-slide" data-title="...">` per page. Elements that appear one at a time get `class="hppt-step"`; elements with the same `data-step="x"` appear together.
- Every page gets `<aside class="hppt-note">` with what the speaker says: key sentences, pauses, hand-overs. Notes are plain text.
- Keep the inlined runtime at the end of `<body>` exactly as it is. Never edit it; never write your own `goto` when the runtime fits.
- Complex visuals (canvas, charts, WebGL) listen to the `hppt:step` event and draw the **final** state for `detail.index`, so jumps and backward moves are correct.
- Inline everything: images as `data:` URLs (compress first, long edge at most 2400 px, JPEG or WebP), SVG inline, no external files. If something cannot be inlined, leave it out.
- Size every element in relative units derived from the viewport (the template's `--u`), so the deck fills any screen.

### 5. Self-check

```sh
python3 scripts/check.py <name>.html
```

Fix every ERROR. Fix each WARNING or explain to the user why it stays. Then, if you can render pages (a browser tool or screenshots), open `<name>.html#hppt=N` for every step N at 16:9, 4:3 and 21:9 sizes, and look for overflow, overlap, text that is too small, and empty pages. Run through `references/checklist.md`. If you cannot render anything, say so in the handover note.

### 6. Pack

```sh
python3 scripts/pack.py <name>.html --minutes <length>
```

Options: `--cover cover.png` (PNG, 1280 × 720), `--font "Family:OFL-1.1"` for each embedded font, `--viewport 1920x1080` only for a fixed-canvas deck, `-o out.hppt`. Packing refuses decks with errors unless `--force` is given; do not use `--force` to hide real problems. Without Python, deliver the HTML and tell the user that an HPPT player can package it.

## Hard rules (from the HPPT spec)

1. **Offline.** No CDNs, web fonts, APIs, analytics, iframes or remote images. Hosts block the network.
2. **Protocol.** Define `window.hppt` before the `load` event — the runtime does this. The deck shows step 0 before the first `goto`.
3. **Deterministic `goto`.** Any step can be reached from any step, forward, backward or by jumping, and the picture depends only on the step index.
4. **No self-advancing.** Never change the step from a timer, `animationend` or media `ended`. Looping background motion is fine if the step does not change.
5. **Steps and notes.** 1 to 2000 steps. Titles up to 80 characters, notes up to 4000; both are plain text.
6. **Responsive by default.** The deck fills any screen from 4:3 to 21:9 with relative units. Use a fixed canvas only when the user explicitly asks for one: then add `<meta name="hppt-viewport" content="width=1920, height=1080">` and wrap the slides in `<div class="hppt-stage">` (the runtime scales a 1920 × 1080 stage).
7. **Fonts.** Use system font stacks with CJK fallbacks. Embed a font only if its license allows redistribution (for example the SIL Open Font License), subset it, inline it as a `data:` URL and declare it when packing. Never embed commercial or platform-restricted fonts.
8. **Size.** The HTML is at most 16 MiB; the package at most 24 MiB.
9. **No persistent storage.** Do not rely on `localStorage`, IndexedDB or cookies.
10. **Media.** Use `<audio>`, `<video>` and Web Audio normally, but make no sound before step 0 is shown; start and stop sound from `goto` of the step that needs it. Never call `setSinkId` or choose devices: the host picks them.
11. **Microphone.** Only with `permissions: ['microphone']` in the protocol object (see `references/protocol.md`), audio only, never the camera, and the deck must still work when access is denied.

## Visual quality bar

- Premium and restrained: one idea per page, one accent color, generous whitespace, few lines and no decoration for its own sake.
- Strong typographic hierarchy: a large title that states the point, short supporting text, at most three levels per page.
- Readable from the back of the room: body text at least about 2 % of the screen width; no more than six lines of body text per page.
- Works in light and dark rooms and on weak projectors: high contrast (WCAG AA at least), no thin gray text on gray, no meaning carried by color alone.
- CJK-friendly: system font stacks that include PingFang SC, Hiragino Sans, Microsoft YaHei and Noto Sans CJK; never tighten letter spacing for CJK text.
- Motion is quiet: fades and short moves under 600 ms, one kind of entrance per page, and `prefers-reduced-motion` respected.
- Original: never imitate a company's brand, logo, product UI or trademarked look, even when asked to make it "look like" one; offer a neutral design in the same spirit instead.

## Converting an existing deck

When the user brings an HTML deck that must play in an HPPT player, keep its design and content. Only: wrap each page in `.hppt-slide` and inline the runtime (or add a correct `window.hppt`), remove self-advancing timers, inline or remove external resources, add notes, then check and pack.

## Common mistakes

- Using `setInterval` to advance slides → remove it; only `goto` changes the step.
- Elements stay visible after going back → use the runtime's `hppt-shown` class in CSS instead of toggling state in your own scripts.
- Google Fonts or a CDN link → replace with the system font stack or an embedded OFL subset.
- A fixed 1920 × 1080 layout nobody asked for → switch to relative units.
- Text measured in `px` → it will be tiny on 4K screens and overflow on small ones; use the `--u` scale.
