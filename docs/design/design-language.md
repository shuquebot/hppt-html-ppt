English | [简体中文](design-language.zh-CN.md)

# HPPT Design Language

HPPT should feel like a premium native presentation app: quiet while you prepare, invisible while you present, and at home in every language. This document turns that feeling into rules. All values live as tokens in [`packages/ui/src/tokens.css`](../../packages/ui/src/tokens.css); components never use raw values.

We learn from Apple's Human Interface Guidelines and Microsoft's Fluent design system, because the player runs on both platforms and should feel native on each. HPPT is not affiliated with either company and uses none of their proprietary assets.

## 1. Principles

1. **The deck is the hero.** Interface chrome steps back. Every element on screen must earn its place; when in doubt, remove it. While presenting, the audience sees only the deck.
2. **Calm confidence.** Large, unhurried type, generous space, one accent color, few borders. Nothing blinks, bounces or competes for attention. Warnings are clear but never alarming.
3. **Native, not imitation.** Use system fonts, system conventions (shortcuts, window controls, menus) and platform behavior. We do not copy another product's look pixel by pixel; we follow the same discipline.
4. **One system, every language.** Layouts, type and copy are designed for English, Chinese and languages we have not shipped yet, including right-to-left scripts.
5. **Reliable over clever.** A presenter is on stage with no time to think. Prefer obvious controls, confirmations for anything that changes what the audience sees, and states that recover by themselves.

## 2. Layout and spacing

- **4-point grid.** All spacing uses the scale 4, 8, 12, 16, 20, 24, 32, 40, 56, 80 (`--space-1` … `--space-10`).
- **Generous margins.** Window content starts at least 24 pt from the edges; empty states and launch screens use 56–80 pt.
- **Alignment over decoration.** Group with space first, then with a subtle background, and only then with a hairline separator. Never use boxes inside boxes.
- **Fixed control heights.** 22 (small), 28 (regular), 36 (large) on desktop; 44 for touch targets on phones.
- **Content width.** Reading text is limited to about 68 characters per line (`--measure`).

## 3. Typography

- **System fonts only.** The interface uses the platform's system typeface through `system-ui`, with CJK fallbacks per language. We never bundle or name platform-restricted fonts.
- **Scale.** Desktop body text is 13 pt, matching native macOS apps.

  | Token | Size / line height | Weight | Use |
  |---|---|---|---|
  | `--text-caption` | 11 / 14 | 500 | Labels, badges, metadata |
  | `--text-footnote` | 12 / 16 | 400 | Secondary text |
  | `--text-body` | 13 / 18 | 400 | Default |
  | `--text-callout` | 15 / 20 | 400 | Emphasized body, notes |
  | `--text-title3` | 17 / 22 | 600 | Section titles |
  | `--text-title2` | 22 / 28 | 600 | Panel titles |
  | `--text-title1` | 28 / 34 | 600 | Window titles, empty states |
  | `--text-display` | 64 / 68 | 300 | Presenter clock and timer |

- **Tracking.** Large Latin text is tightened slightly (−0.01 to −0.02 em). CJK text is never tightened.
- **Numbers.** Timers, counters and page numbers use tabular figures so they do not jitter.
- **Weight, not color, for hierarchy** — then size, then the secondary label color. Never more than three levels in one view.

## 4. Color

- **Neutral first.** Surfaces are neutral grays; text uses four label levels (primary, secondary, tertiary, quaternary) defined as opacities so they work on any surface.
- **One accent.** HPPT Blue marks the primary action, selection and focus. Never use it for decoration.
- **Status colors** are reserved for meaning: red for destructive or broken, orange for attention, green for ready. Always pair color with an icon or text.
- **Light and dark** are designed together, not inverted. Dark mode uses slightly lifted grays for elevation instead of shadows.
- **Presentation surfaces are pure black** (`--present-bg`) in both themes, so projectors show no gray glow.
- **Contrast.** Text meets WCAG 2.1 AA (4.5:1; 3:1 for text 18 pt and larger and for meaningful icons) in both themes.

## 5. Materials and depth

- Three surface levels: **canvas** (window background), **surface** (lists, cards), **elevated** (popovers, sheets, menus).
- Elevated surfaces in light mode get a soft, wide shadow; in dark mode a lighter gray and a hairline highlight.
- Translucent materials (`backdrop-filter`) are used only for floating controls over content, such as the presenter toolbar and the single-screen HUD. Never for large panels or behind text that must stay readable.
- Hairlines are 1 device pixel (0.5 pt on Retina displays).

## 6. Shape

- Corner radii: 6 (small controls), 8 (buttons, fields), 12 (cards, thumbnails), 16 (panels, sheets), capsule for toggles and pills.
- Nested shapes use concentric radii: inner radius = outer radius − padding.
- Slide thumbnails keep the deck's 16:9 ratio and a 12 pt radius with a hairline outline, so dark slides do not melt into dark backgrounds.

## 7. Motion

- **Purposeful and quick.** Durations: 120 ms (hover, press), 200 ms (small transitions), 320 ms (sheets, panels). Nothing longer than 400 ms in the interface.
- **Curves.** Ease-out for entering, ease-in for leaving, and a gentle spring with very little overshoot for sheets.
- **Never animate the deck itself.** The player does not add transitions between steps; the deck owns its own animation.
- **Reduced motion.** When the system asks for reduced motion, movement becomes a short cross-fade.

## 8. Iconography

- A single in-house set of line icons on a 20 pt grid, 1.5 pt stroke, rounded caps and joins, optically centered.
- Icons accompany text; an icon on its own must have an accessible label and a tooltip.
- No emoji in the interface. No platform-restricted symbol fonts. Third-party icons only under MIT, ISC or similar licenses, redrawn to match the set.

## 9. Writing

- **Short and specific.** Say what happened and what to do next. Verbs first on buttons: "Present", "Open deck", "Switch".
- **English:** sentence case everywhere ("Audio output", not "Audio Output"), no exclamation marks, no "please" on buttons, contractions are fine.
- **Chinese:** no trailing period on buttons and labels; full-width punctuation; a space between Chinese and Latin text or numbers ("连接 HDMI 显示器").
- **Never blame the user.** "This deck needs a newer player" instead of "Invalid file".
- **Destructive and audience-visible actions** name the object: "Switch to “Annual Review”?" rather than "Are you sure?".

## 10. Internationalization

- Every user-facing string comes from translation files using ICU message syntax (plurals, variables). No string concatenation.
- The document's `lang` attribute follows the interface language, so Chinese, Japanese and Korean text uses the right glyph forms.
- Layouts never assume text length: buttons grow with their label, and labels may wrap to two lines. Test with English, Chinese and German-length strings.
- Use logical CSS properties (`margin-inline-start`, `inset-inline-end`) so right-to-left languages can be mirrored. Media controls and the timeline are not mirrored.
- Dates, times, numbers and durations are formatted with `Intl` for the user's region.

## 11. Accessibility

- Every action is reachable by keyboard, in a logical order, with a visible focus ring (`--focus-ring`).
- All controls have accessible names for VoiceOver and Narrator.
- Respect system settings: reduced motion, increased contrast, reduced transparency (translucent materials become solid).
- Never convey information through color alone.

## 12. Presentation surfaces

- **Audience screen:** the deck fills the whole screen at its native size, nothing else. Only a deck that declares a fixed canvas is scaled, letterboxed on pure black. The cursor hides after 2 seconds without movement.
- **Presenter view:** dark by default regardless of theme, to keep the room dark. The current slide, next step, notes and time are the only primary elements; everything else appears on demand.
- **Confirmation before audience-visible changes** that are not a step forward or back, such as switching decks or ending the show.
- **Clickers only move steps.** A presentation clicker never opens menus, switches decks or changes layout.

## 13. What we avoid

- Gradients, glows and heavy shadows as decoration.
- Multiple accent colors, colored backgrounds for whole panels.
- Modal dialogs for information that could be inline.
- Splash screens, onboarding carousels, upgrade prompts.
- Copying another company's logos, icons, fonts, sounds or product names.

## 14. References

- Apple Human Interface Guidelines — https://developer.apple.com/design/human-interface-guidelines/
- Microsoft Fluent 2 — https://fluent2.microsoft.design/
- WCAG 2.1 — https://www.w3.org/TR/WCAG21/
- ICU MessageFormat — https://unicode-org.github.io/icu/userguide/format_parse/messages/
