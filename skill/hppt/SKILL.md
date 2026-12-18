---
name: hppt
description: Create and adapt offline HTML presentation projects with separate media, speaker notes and keyboard, clicker and phone navigation. Deliver an editable project ZIP for HPPT. Use when the user asks for slides, a deck, a presentation, a keynote-style talk, a pitch, a lecture or class deck, or mentions HPPT, .hppt or hppt.dev, or wants an existing HTML deck fixed so it plays reliably offline.
license: MIT
metadata:
  version: "1.0.0"
  protocol: "window.hppt v1"
  format: "project ZIP, hppt/2, hppt/1"
  homepage: "https://www.hppt.dev"
---
English | [简体中文](SKILL.zh-CN.md)

# HPPT decks

Default to an **editable offline project and an importable ZIP**. Keep images, audio and video in separate files. The deck implements the HPPT deck protocol (`window.hppt`) through the bundled reference runtime, so it plays in a browser and in an HPPT player with steps, speaker notes and a presenter view.

Files in this skill (paths relative to this file):

| Path | Use |
|---|---|
| `assets/template.html` | Responsive starter deck with the runtime already inlined. Start every deck from it. |
| `assets/hppt-runtime.js` | Reference runtime. Inline it unmodified. |
| `scripts/check.py` | Static self-check. Python 3.9+, standard library only. |
| `scripts/pack.py` | Legacy `hppt/1` only. Embeds local media. Keep it away from project exports. |
| `references/protocol.md` | Protocol, markup, media and microphone rules. Read when going beyond the template. |
| `references/design.md` | Visual rules, layouts and the anti-patterns list. Read before designing. |
| `references/checklist.md` | Final review checklist. Read before delivering. |

## Deliverables

Deliver this layout with only the files used. Keep source names short and descriptive.

```text
talk/
├── index.html
├── css/theme.css
├── js/scenes.js
├── assets/images/cover.webp
├── assets/video/demo.mp4
├── assets/audio/intro.mp3
└── README.md
```

Keep slides, notes and runtime entry in HTML, styles in CSS and scene logic in JS. Document preview, editing, asset credits and packaging in the README. Report page and step counts, duration, fonts and unverified items.

**No Base64 media or data URLs in HTML, CSS, JS or JSON.** Only produce a standalone HTML export when explicitly requested. Preserve separate source files. If you cannot attach files, provide each text file by path and a media inventory.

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

Copy `assets/template.html` to `talk/index.html` and replace its content. Rules:

- One `<section class="hppt-slide" data-title="...">` per page. Elements that appear one at a time get `class="hppt-step"`; elements with the same `data-step="x"` appear together.
- Every page gets `<aside class="hppt-note">` with what the speaker says: key sentences, pauses, hand-overs. Notes are plain text.
- Keep the inlined runtime at the end of `<body>` exactly as it is. Never edit it; never write your own `goto` when the runtime fits.
- Complex visuals (canvas, charts, WebGL) listen to the `hppt:step` event and draw the **final** state for `detail.index`, so jumps and backward moves are correct.
- Use static relative URLs. In HTML use `<img src="assets/images/cover.webp" alt="Cover">` and `<video src="assets/video/demo.mp4" poster="assets/images/cover.webp" playsinline preload="none"></video>`. In `css/theme.css` use `url("../assets/images/cover.webp")`. Reuse one copy of each asset. Small vector diagrams can use inline SVG markup.
- Link CSS with `<link rel="stylesheet" href="css/theme.css">`. Use local classic scripts. Load `js/scenes.js` before the runtime so it sees the first step. Bind textures to declared images. Avoid dynamic asset paths, network dependencies, fetch and imports requiring a server.
- Cancel obsolete timers and frame callbacks. Stop drawing inactive WebGL scenes and reuse or release their resources. Custom animations may implement `window.hppt.replay()` to replay the current step without moving.
- Size every element in relative units derived from the viewport (the template's `--u`), so the deck fills any screen.

### 5. Self-check

From the skill directory, pass the **project directory** to the checker. A file argument runs the standalone HTML rules.

```sh
python3 scripts/check.py /path/to/talk/
```

Fix errors and investigate warnings. Inspect `index.html#hppt=N` at 16:9, 4:3 and 21:9. Check every step against `references/checklist.md`. Report untested cases.

### 6. Deliver the project ZIP

Zip the contents of the clean project directory with `index.html` at the archive root. Exclude secrets, caches and unused originals. For example, from inside the project, omitting any unused paths:

```sh
python3 -m zipfile -c ../talk.zip index.html css js assets README.md
```

Extract to a fresh location and test offline. Import the ZIP in HPPT 0.2.0+ and save a regular `.hppt` if requested and available. Supported media use separate `hppt/2` entries. Never rename a ZIP to `.hppt`. If HPPT is unavailable, deliver the ZIP and state which checks remain.

Use `python3 scripts/pack.py talk.html` only for an explicitly requested legacy `hppt/1` export. It embeds media. Password-protected exports also require embedded media.

## Hard rules (from the HPPT spec)

1. **Offline.** No CDNs, web fonts, APIs, analytics, iframes or remote images. Hosts block the network.
2. **Protocol.** Define `window.hppt` before the `load` event — the runtime does this. The deck shows step 0 before the first `goto`.
3. **Deterministic `goto`.** Any step can be reached from any step, forward, backward or by jumping, and the picture depends only on the step index.
4. **No self-advancing.** Never change the step from a timer, `animationend` or media `ended`. Looping background motion is fine if the step does not change.
5. **Steps and notes.** 1 to 2000 steps. Titles up to 80 characters, notes up to 4000; both are plain text.
6. **Responsive by default.** The deck fills any screen from 4:3 to 21:9 with relative units. Use a fixed canvas only when the user explicitly asks for one: then add `<meta name="hppt-viewport" content="width=1920, height=1080">` and wrap the slides in `<div class="hppt-stage">` (the runtime scales a 1920 × 1080 stage).
7. **Fonts.** Use system font stacks with CJK fallbacks. Embed a font only if its license allows redistribution (for example the SIL Open Font License), subset it, inline it as a `data:` URL and declare it when packing. Never embed commercial or platform-restricted fonts.
8. **Size.** Keep the assembled HTML and code within 16 MiB. Separate hppt/2 media are excluded. The 24 MiB package limit applies to hppt/1.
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

When the user brings an HTML deck that must play in an HPPT player, keep its design and content. Work on a copy. Extract embedded media without re-encoding, deduplicate, keep the correct extensions and update the HTML, CSS and JS references. List missing assets. Preserve existing rendering functions, repair navigation, add notes, then verify and zip the project.

## Common mistakes

- Using `setInterval` to advance slides → remove it; only `goto` changes the step.
- Elements stay visible after going back → use the runtime's `hppt-shown` class in CSS instead of toggling state in your own scripts.
- Google Fonts or a CDN link → replace with the system font stack or an embedded OFL subset.
- A fixed 1920 × 1080 layout nobody asked for → switch to relative units.
- Text measured in `px` → it will be tiny on 4K screens and overflow on small ones; use the `--u` scale.
