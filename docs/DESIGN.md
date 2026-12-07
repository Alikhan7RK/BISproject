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

> **Design v2 (Mon 7 Dec):** the app moved towards two light nutrition-app reference boards,
> keeping our colours, fonts and logo. What changed is in the section
> [Design v2](#design-v2-what-changed) at the end; where it disagrees with older text above, v2 wins.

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
| `--shadow-soft` | light grey-green shadow | darker shadow | every `.card` (v2) |

Fixed colours (same in both themes): saffron `#F4C77B` (hero button, protein, scanner corners),
mint `#8FD9B0` (carbs), rose `#E9A6C3` (fat). Hero text `#F1F7F2`, hero secondary `#A7D9B9`.

## Type

- Headings and big numbers: **Bricolage Grotesque** 700–800, slight negative letter-spacing.
- Everything else: **Inter** 400–700, body 14 px.
- Load both from Google Fonts in `index.html`.

## Shapes and spacing

- Radius: hero 28 px, cards **24 px**, photos 18 px, inner tiles 16 px, buttons 12–14 px, chips 999 px.
- Card padding 22–24 px; gap between cards 20 px.
- Touch targets at least 44 px high.
- Cards have **no border**: white card + soft shadow (`--shadow-soft`) on the sage background.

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

## Design v2: what changed

Goal: lighter and more photographic. Same colours, fonts, logo and behaviour.

**Global (`styles.scss`)**
- `.card`: radius 24 px, `box-shadow: var(--shadow-soft)`, a bit more padding; search fields float
  with the same shadow.
- New shared classes:
  - `.photo` + `.tint-N`: the dish image, or the tinted first letter when there is none. Size it from the page.
  - `.arrow-btn`: round arrow in a card corner.
  - `.stat-tile`: big number with a caption.
  - `.list-row` + `.list-icon`: settings rows (`.danger-row` for Log out).
  - `.section-head`: title above a row of cards.
  - `.chip-row`: filter chips that wrap. `.chip.clip`: a chip that is cut with "…" inside its card.
  - `.float-chip` + `.pulse`: a white chip over a photo.
  - `.pcf`: the "P 12 · C 40 · F 9 g" line.
  - `.btn.pill`.
- Chart helpers live in `shared/chart.ts`: theme colours (`css()`, `withAlpha()`), the dashed goal-line
  plugin, weekday labels.

**Navigation**
- Desktop: side menu as before, with **Analytics** added.
- Under 900 px, regular users get a **bottom tab bar**: Home, Analytics, a round raised "+" (Add meal),
  Dishes, Profile. It replaces the top bar and menu. An orange dot on Profile means unread
  recommendations. History, Recommendations and Search are rows in the Profile list on phones.
- Nutritionists keep the top bar + menu panel on phones.

**Dashboard**
- Greeting + date on the sage background, saffron "Snap a meal" pill.
- The dark hero is replaced by a **white calorie card**: ring (track `--soft`, three macro arcs) with
  kcal in the middle and the macros list with bars on the right.
- Side column: a small **status card**, "You're on track" (green check) or "Over your goal"
  (warm), and the **"Track food with AI"** promo card (`--coach` background, links to Add meal).
- **Today's meals**: a horizontal row of cards with the dish photo (`Dish.image`, tinted letter
  as fallback), meal type, time, portion / AI %, kcal, P/C/F. Ends with a dashed "+ Add dinner" slot.
- The weekly bar chart stays, with a link to Analytics.

**Analytics** (`/analytics`, regular users)
- Week / Month segmented control (`GET /api/meals/weekly/?days=7|30`).
- Average kcal per day (counts only days with meals), "n of m days within goal".
- Smooth line chart (`tension 0.4`) with a soft green gradient fill and the dashed goal line.
- Macros donut: share of calories from protein / carbs / fat, from `GET /api/meals/summary/?date=`
  for each day with meals. Our own legend shows g/day and %.

**Profile**
- Header card: avatar, name, role, **three stat tiles**: weight, height and age when known
  (`GET /api/profile/health/`, or `NutritionGoal.weight_kg`), otherwise the daily kcal goal and
  protein goal.
- A settings list: Personal info, My goal and My nutritionist open their form inside the list.
  Language (EN/RU/KZ) and Dark mode work right in their row. Log out is the last row.

**Dishes**
- Recipe-style cards: photo on top, category chip (cut with "…", never sticks out), name,
  kcal / 100 g, P/C/F, arrow button → Add meal with that dish chosen (`/add-meal?dish=ID`).
- Category filter as chips. Search is debounced. **All** matching dishes are loaded, not only the
  first page of 20 (`ApiService.allDishes`).

**Add meal**
- While recognizing: an "Analyzing your meal…" chip over the photo (plus the scan line).
- The best result (≥ 60 %) appears as a white card that **overlaps the bottom of the photo**:
  thumb, name, %, kcal and P/C/F for the default portion. Top-3 suggestions stay below.
- "Choose manually" searches the server as you type and lists all matches, with dish photos.

