English | [简体中文](README.zh-CN.md)

# HPPT host conformance suite

Small decks that each exercise one host behavior from the [HPPT specification](../spec/hppt-v1.md). Use them to test an HPPT player, or any other host, by hand. Machine-readable expectations are in [`expected.json`](expected.json).

Every deck is a single self-contained HTML file. It shows its id, what it tests and the expected behavior at the top, the current step in large type, and a short event log at the bottom. Decks that should load nothing use only the reserved `.example` domain, which never resolves, so no test can reach a real server.

## 1. Decks

| # | Deck | Tests | Expected host behavior |
|---|---|---|---|
| 1 | [`steps-number`](decks/01-steps-number.html) | `steps` as a number | Detects `window.hppt`, lists 5 steps (0–4) with generic titles and no notes; every jump shows exactly the requested number. |
| 2 | [`steps-array`](decks/02-steps-array.html) | `steps` array with `title`, `note`, `page`; `minutes` | 6 steps on 3 pages; page indicator 1, 1, 2, 2, 2, 3; notes only on steps 0, 2, 4, 5, with the line break in note 0 kept; countdown defaults to 3 minutes. |
| 3 | [`legacy-huique`](decks/03-legacy-huique.html) | `window.huique` alias | Detected through `window.huique` (no `window.hppt` exists); 4 steps titled Legacy 1–4; note on step 0. |
| 4 | [`async-goto`](decks/04-async-goto.html) | `goto` returning a Promise | Waits about 600 ms on steps 0–2; on step 3 (8 s) stops waiting after 5 s and stays responsive; the rejected Promise on step 4 counts as resolved, with nothing shown to the audience. |
| 5 | [`late-protocol`](decks/05-late-protocol.html) | Protocol defined on `DOMContentLoaded` | Detects 3 steps; no fallback to simulated keys. The deck log shows "load fired: false" at definition. |
| 6 | [`single-page`](decks/06-single-page.html) | No protocol at all | After the whole detection order (simulated keys change nothing) plays it as 1 step and tells the user no protocol was found; nothing alarming on the audience screen. |
| 7 | [`responsive`](decks/07-responsive.html) | Responsive viewport (rule 9) | On the audience screen the deck reports the screen's CSS size and aspect, and the corner squares touch the screen corners (no letterboxing). Previews report the **same** numbers, rendered at audience size and scaled down. |
| 8 | [`fixed-canvas`](decks/08-fixed-canvas.html) | `hppt-viewport` meta, 1280 × 720 | The deck sees exactly 1280 × 720 and shows "OK" in green everywhere, including previews; uniform scaling, pure black bars; the circle on step 1 stays round. |
| 9 | [`html-notes`](decks/09-html-notes.html) | Markup in titles and notes; invalid field types | Every title and note appears character for character (tags, entities, quotes); nothing is bold, no image loads, no script runs, the host window title never becomes "pwned"; RTL and emoji text do not break the layout; step 4's invalid fields are ignored and the deck still has 5 steps. |
| 10 | [`long-text`](decks/10-long-text.html) | String limits | Step titles (about 300 characters, Latin and CJK) cut to at most 80 characters on a character boundary; the 10 000-character note cut to at most 4000; the very long deck title truncated in the UI; the presenter view stays responsive. |
| 11 | [`many-steps`](decks/11-many-steps.html) | Step limit | Uses steps 0–1999 only and tells the user the deck declared 2500; never calls `goto(2000)` or higher (the deck would log it in red); the step list stays fast. |
| 12 | [`network`](decks/12-network.html) | Offline rule and CSP (§6) | Every request is blocked (image, CSS background, web font, stylesheet, script, fetch, XHR, beacon, WebSocket, and the fetch made on step 1); every log line reads "blocked"; the host lists the blocked URLs, each once; the deck stays playable. |
| 13 | [`storage`](decks/13-storage.html) | No persistent storage (rule 7) | The deck plays all 3 steps whether storage calls throw or work in memory; after closing and reopening, "localStorage visits" never reports PERSISTED; nothing is shared with other decks or the host. |
| 14 | [`self-advance`](decks/14-self-advance.html) | Self-advancing deck (violation of rule 4) | The host's step counter never moves on its own; after the picture self-advances, "next" calls `goto(hostIndex + 1)`; recommended: the pre-show check warns that the picture changes without input. |
| 15 | [`keyboard-fight`](decks/15-keyboard-fight.html) | Hostile key handlers and focus grabbing | Arrows, Space, Page Up/Down and clickers move exactly one step each way; no red "deck received key" or "got focus" lines; the focus-trap input stays empty; host shortcuts keep working. |
| 16 | [`media`](decks/16-media.html) | Audio, autoplay video, Web Audio (§7.1) | Silent until step 1; tones on steps 1 and 3 play on the host-selected output device; previews are silent; blackout mutes; leaving a step stops its sound and jumping 3 → 1 plays only the 440 Hz tone; step 2 shows a moving square in a muted autoplay video. |
| 17 | [`microphone-declared`](decks/17-microphone-declared.html) | Declared microphone, camera, device list (§7.2–7.3) | Asks the user before presenting; after confirmation the level bar on step 1 moves on the audience screen only, from the microphone chosen in the host, without changing the OS default; previews get a silent track; camera rejected on step 2; `enumerateDevices` returns one virtual input on step 3; if declined, the deck still plays; capture stops when the show ends. |
| 18 | [`microphone-undeclared`](decks/18-microphone-undeclared.html) | Undeclared microphone; `setSinkId` | The pre-show check asks the user and tells the author to declare `"microphone"`; without confirmation `getUserMedia` rejects or yields silence; `setSinkId` rejects or has no effect on the output device; the deck stays presentable. |

## 2. Running the suite in an HPPT player

1. Open each deck in the player (drag the file in, or use Open deck).
2. Read the expectations at the top of the deck and in the table above, then present it with a second screen (or the single-screen mode) and the presenter view open.
3. Exercise the deck: step forward and back, jump to the first, last and a middle step from the step list, open previews, black out, and end the show.
4. Record pass or fail per row. A deck passes only if every expectation in its row holds.

Useful extras: run the network deck with a proxy or packet capture to confirm nothing leaves the machine; run the media and microphone decks with a non-default output and input device selected in the player.

## 3. Running in a browser

Open any deck file directly (double-click). The arrow keys work, and you can inspect `window.hppt` in the developer tools. A plain browser is **not** a sandboxed host, so the following behave differently there and are expected to "fail":

- `network`: requests are attempted (they fail only because `.example` never resolves).
- `storage`: storage works and may persist.
- `keyboard-fight`: the deck receives the keys and reverses them.
- `fixed-canvas`: browsers ignore `hppt-viewport`, so the deck shows MISMATCH.
- `microphone-*`: the browser's own permission prompt appears.

The browser run is still useful to confirm that each deck itself works.

## 4. Static checks

The skill's checker reports the expected findings for every deck; the test suite verifies them against the `lint` and `lintCodes` fields of `expected.json`:

```sh
python3 skill/hppt/scripts/check.py conformance/decks/12-network.html
python3 skill/hppt/scripts/test_scripts.py
```

## 5. `expected.json`

One entry per deck with `id`, `file`, `title`, `tests`, `protocol` (`"hppt"`, `"huique"` or `null`), `steps` (declared; `hostSteps` when the host must use fewer), `pages`, `notes` (step index → exact text, or `{ "length", "displayMax" }`), `viewport` (`"responsive"` or `{ "width", "height" }`), `mustBlock` (URLs), `permissions`, `lint` and `lintCodes` (expected `check.py` result), and `expect` (the expectations in words). Some decks add fields such as `stepTitles`, `stepPages`, `asyncGoto`, `limits`, `media` or `violation`.
