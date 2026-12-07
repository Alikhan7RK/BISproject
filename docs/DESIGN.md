# NutriScan design guide

The approved look for the app. Mockups are in `docs/design/`:

| File | Screen |
|---|---|
| `Main.dc.html` | Dashboard ("Today") |
| `AddMeal.dc.html` | Add meal (photo → AI → confirm) |
| `Onboarding.dc.html` | 7-step onboarding + "Your plan" |

The mockups are **reference sources, not Angular code**. They use a small design runtime
(`support.js`, `{{holes}}`, `<sc-for>`, `<sc-if>`), so they do not open directly in a browser.
Read the markup and the inline styles, and the `renderVals()` script at the bottom of each file:
it has the exact colours for light and dark (`t = dark ? {...} : {...}`) and the demo data.
Rebuild the same look in Angular with the CSS variables below. Do not copy the runtime syntax.

Live mockup (Alikhan's link): https://claude.ai/artifact/NQgSQPkzmydp8rdXdLrh2q

## Mood

Calm, clean, a little warm. Lots of air, rounded cards, no borders where a soft background is
enough. One dark green "hero" card per page. One quiet local motif: the Kazakh
**qoshqar müiz** (ram's horn) ornament, used small in the logo and large and faint
(opacity 0.12–0.14) as a watermark in hero panels. Never more than one ornament per screen.

## Colours (CSS variables in `src/styles.scss`)

Theme is chosen with `<html data-theme="light|dark">`.

| Variable | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#EEF2EC` | `#0B1510` | page background (sage) |
| `--card` | `#FFFFFF` | `#13201A` | cards |
| `--soft` | `#F1F4EF` | `#1C2B23` | inner tiles, tracks, inactive chips |
| `--border` | `#D6DED5` | `#2A3D32` | dashed slots, input borders |
| `--text` | `#10231A` | `#E6EFE9` | main text |
| `--muted` | `#56665D` | `#9AAB9F` | secondary text |
| `--accent` | `#1F6B45` | `#7BD3A0` | primary buttons, active nav, ring track |
| `--on-accent` | `#FFFFFF` | `#08281A` | text on accent |
| `--hero` | `#173B2A` | `#123222` | the dark green hero card |
| `--coach` | `#E3EEE5` | `#16271E` | AI coach card |
| `--warm` | `#C2410C` | `#E07A3F` | streak, over-goal bars, unread badge |
| `--warn-bg` / `--warn-text` | `#FDEBDD` / `#8A3510` | `#3A2212` / `#F8C9A2` | allergy warnings |
| `--water` | `#2F8FC4` | `#6CC4F0` | water glasses |

Fixed colours (same in both themes): saffron `#F4C77B` (hero button, protein, scanner corners),
mint `#8FD9B0` (carbs), rose `#E9A6C3` (fat). Hero text `#F1F7F2`, hero secondary `#A7D9B9`.

## Type

- Headings and big numbers: **Bricolage Grotesque** 700–800, slight negative letter-spacing.
- Everything else: **Inter** 400–700, body 14 px.
- Load both from Google Fonts in `index.html`.

## Shapes and spacing

- Radius: hero 28 px, cards 22 px, inner tiles 16 px, buttons 12–14 px, chips 999 px.
- Card padding 18–22 px; gap between cards 18 px.
- Touch targets at least 44 px high.
- Cards have **no border** in the new look (background contrast is enough).

## Components

- **Side menu** (desktop): logo, nav items (active = white card + small green dot), unread badge
  on Recommendations, at the bottom EN/RU/KZ segmented control + Dark mode switch.
  On phones it becomes a top bar or bottom tabs.
- **Hero card** (dashboard): greeting, date, one-line status, "Snap a meal" (saffron) and
  "Ask AI coach" buttons, calorie ring with three macro arcs (SVG circles with
  `stroke-dasharray`), macro bars.
- **Meal timeline** ("Today's plate"): time · dot on a vertical line · meal name · dish tiles.
  An empty meal is a dashed "+ Add dinner" slot.
- **Dish tile**: rounded square with a soft tint and the first letter (or the dish image),
  name, "250 g · AI 86%" or "chosen manually", kcal, optional "Gluten" warning chip.
- **AI coach card**: chat bubble, 2–3 quick-question chips, input with send button.
- **Scanner frame** (add meal): dark green photo area, four saffron corners, slow scan line
  while recognizing.
- **Onboarding**: dark green side panel with big step number (01…07) and "why we ask" text,
  progress bar, large option cards (radio = circle, multi-select = rounded square), Back / Next,
  Skip.

## Motion

Only small and slow: cards lift 2–3 px on hover, sections fade up on load, ornament sways
over 7 s, scan line moves while waiting for the AI. Wrap all of it in
`@media (prefers-reduced-motion: reduce) { ... none }`.

## Rules

- Every visible string through ngx-translate (en, ru, kk). Units "kcal"/"g" translated.
- Keep contrast at least 4.5:1 for text. Use the variables, never raw hex in components.
- Icons: simple inline stroke SVGs (no emoji, no icon font needed).
