English | [简体中文](design.zh-CN.md)

# Design guide

How to make an HPPT deck look premium on any screen. The template (`assets/template.html`) already follows these rules; change content first and styling second.

## 1. Principles

1. **One idea per page.** The title states the point as a sentence ("Costs fell tenfold"), not a topic ("Costs").
2. **Restraint.** One accent color, one or two typefaces, no decoration that carries no meaning. When in doubt, remove it.
3. **Hierarchy.** Size first, then weight, then color. At most three levels on a page.
4. **Space.** Margins of at least 6 % of the width; let a big number or a short quote stand alone.
5. **The room.** A deck is read from 10 m away on a projector that washes out color. Design for that, not for a laptop at arm's length.

## 2. Responsive layout

Decks are responsive by default: the host gives them the whole screen, whatever its shape.

- Define one unit from the viewport and size everything with it. The template uses `--u: min(1vw, 1.7778vh)`, which is 1/100 of the largest 16:9 area that fits. Type, spacing and lines all derive from `--u`.
- Center content in a readable column on very wide screens: `padding-inline: max(7u, (100vw − 172u) / 2)`.
- Use CSS grid and flex for structure; avoid absolute positioning of text.
- Never size text in `px`. Never rely on a fixed 1920 × 1080 canvas unless the user asks for one.
- Test at least 4:3 (1024 × 768), 16:9 (1920 × 1080), 16:10 (1440 × 900) and 21:9 (2560 × 1080).

## 3. Typography

| Role | Size (template token) | Weight | Notes |
|---|---|---|---|
| Display / cover title | `6.6u` | 600–700 | Up to two lines; `text-wrap: balance`. |
| Page title | `4.2u` | 600–700 | One line where possible, a sentence. |
| Lead | `2.5u` | 400 | Secondary color. |
| Body | `2.2u` | 400 | At most six lines per page; about 60 characters per line, about 28 CJK characters. |
| Caption, source, page number | `1.45u` | 400–500 | Never smaller. |

- System font stacks only, with CJK fallbacks:
  - Sans: `system-ui, -apple-system, "Segoe UI", "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`
  - Serif (quotes): `Georgia, "Noto Serif", "Times New Roman", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif`
  - Mono (labels, code): `ui-monospace, Menlo, Consolas, "Liberation Mono", monospace`
- For Japanese decks put `"Hiragino Sans", "Yu Gothic", "Noto Sans CJK JP"` before the Chinese families; for Korean, `"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR"`. Set `<html lang>` to match.
- Tighten large Latin text slightly (−0.01 to −0.025 em). Never tighten CJK text.
- Use tabular figures for numbers that change or align (`font-variant-numeric: tabular-nums`).
- Embedded fonts only under a redistribution license such as OFL, subset to the characters used, inlined as `data:` URLs and declared with `pack.py --font`.

## 4. Color and themes

- Define colors as CSS variables per theme and switch with `data-theme="dark"` or `"light"` on `<html>`.
- Dark rooms and stages: near-black background (#0d0e10), warm off-white text. Bright rooms and weak projectors: warm off-white background (#f6f4ef), near-black text.
- One accent color, used for emphasis, numbers and the active state; never for large areas. Pick an accent that keeps 4.5:1 contrast on the background in both themes.
- Secondary text as the foreground color at about 64 % opacity, so it adapts to both themes.
- Avoid pure saturated red and green together (color blindness), gray text below AA contrast, and full-bleed gradients.

## 5. Layouts

The template provides these; combine them rather than inventing new ones per page.

| Layout | When |
|---|---|
| Cover | Title, one-sentence promise, presenter and event. |
| Section divider | Large numeral and section title; a breathing pause. |
| Points | A title plus 2–4 numbered points revealed one per step. |
| Quote | One real, attributed quote; attribution revealed on the next step. |
| Big number | One figure, one caption, the source as a step. |
| Two columns | Before/after or option A/B, each column one step. |
| Closing | The one sentence to remember, then contact details. |

Other useful patterns: full-bleed image with a short caption, a timeline of 3–5 points, a simple chart drawn in inline SVG with one highlighted series, a code block in the mono stack with line-by-line reveal.

## 6. Motion

- Fades and short moves (about 1u) of 400–600 ms with an ease-out curve. One entrance style per page.
- Animate only a single step forward; the runtime adds `hppt-jump` for jumps and backward moves — disable transitions there.
- Respect `prefers-reduced-motion` with a short cross-fade or no motion.
- Looping background motion must not change the step and should be subtle enough not to distract.

## 7. Images and data

- Save optimized images in `assets/images/`. Aim for a long edge up to 2400 px and about 80% JPEG or WebP quality. Use SVG markup for diagrams and icons.
- Every chart needs a title that states the conclusion, labeled axes or direct labels, and a source line.
- Never invent data. Use the user's figures or mark placeholders clearly.

## 8. What to avoid

- Purple-blue gradient backgrounds, glassmorphism cards, glowing outlines and drop shadows as decoration.
- "Icon plus three cards" on every page; emoji used as icons.
- Bouncing or spinning entrances; more than one animation style per page.
- Walls of text, full sentences read from the slide, more than six body lines.
- Buzzword titles with no claim.
- Imitating a company's brand, logo, product interface, typeface or signature look. If the user asks for "the style of" a brand, deliver a neutral design with a similar mood and say why.
- Stock-photo clichés (handshakes, lightbulbs, people pointing at screens).
