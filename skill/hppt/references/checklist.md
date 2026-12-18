English | [简体中文](checklist.zh-CN.md)

# Delivery checklist

Go through this list before handing a deck over. `scripts/check.py` verifies the items marked (auto); the rest need your eyes or a rendered screenshot.

## 1. Protocol

- [ ] The runtime is inlined unmodified at the end of `<body>`, or `window.hppt` is defined before `load` (auto).
- [ ] Step and page counts match the outline; at most 2000 steps (auto).
- [ ] Every page has a title (`data-title` or `h1`–`h3`) and speaker notes (auto).
- [ ] Opening `#hppt=N` for the last step, then the first, then a middle step, shows the right picture each time (jump test).
- [ ] Going back one step at a time hides exactly one reveal group each time.
- [ ] Nothing changes on screen without a key press, apart from looping background motion (auto, partly).

## 2. Offline and size

- [ ] No `http://`, `https://` or `//` resources, no web fonts. Static project paths resolve locally and media are separate files (directory check).
- [ ] Fonts are system stacks, or embedded OFL subsets declared with `--font` (auto).
- [ ] The HTML is under 16 MiB; images are compressed (auto for size).
- [ ] No iframes, `object`, `embed`, `alert`, pop-ups or storage dependencies (auto).

## 3. Layout on every screen

- [ ] Checked at 4:3, 16:9 and 21:9: nothing overflows, overlaps or is cut off.
- [ ] `<meta name="viewport">` is present (auto); a fixed canvas is declared with `hppt-viewport` only if the user asked for it (auto for syntax).
- [ ] The smallest text is still readable at the back of the room (at least `1.45u` in the template scale).
- [ ] At most six lines of body text per page.

## 4. Visual quality

- [ ] One accent color; hierarchy by size and weight; generous margins.
- [ ] Contrast meets WCAG AA in the chosen theme; readable on a washed-out projector.
- [ ] CJK text uses CJK-capable fonts and is not letter-spaced tighter.
- [ ] Motion is quiet and identical in style across pages; reduced motion respected.
- [ ] No brand imitation, no emoji icons, no decorative gradients or glows.

## 5. Content

- [ ] Titles state conclusions.
- [ ] All numbers, quotes and sources come from the user or are clearly marked as placeholders.
- [ ] `<title>` and `<html lang>` are set (auto).
- [ ] Notes contain what the speaker will actually say, not a copy of the slide.

## 6. Media and microphone

- [ ] No sound before step 0 is shown; sound starts and stops in `goto` of its step.
- [ ] No `setSinkId`, `enumerateDevices` or camera requests (auto).
- [ ] Microphone use is declared with `permissions: ['microphone']` and the deck works when access is denied (auto for the declaration).

## 7. Handover

- [ ] Deliver source and ZIP. Extract to a fresh folder, open the root `index.html` offline and test backgrounds, images, media and notes. Test ZIP import in HPPT.
- [ ] Page count, step count, estimated minutes, fonts and their licenses stated.
- [ ] Everything you could not verify is listed, for example "not visually checked at 21:9".
