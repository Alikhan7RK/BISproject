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

> **Design v3 (Mon 7 Dec):** the app now follows the reference board `docs/design/ref/target.png`
> (local only, not in git), keeping our name, logo and fonts. See [Design v3](#design-v3-what-changed)
> at the end; where it disagrees with older text above, v3 wins.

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

## Design v3: what changed

Goal: look like the reference board (light dashboard, dark panel, analytics panel) with our
name, ram's-horn logo, Bricolage Grotesque + Inter and all current behaviour.

**Tokens (`styles.scss`)**
- Light (default): page `--bg` `#F2F5F1`, new `--accent-soft` (`#E4F2E8`, active nav pill and
  `.chip.accent`), `--hero-grad` (white → pale green, dashboard hero).
- Dark, redone like the dark panel: `--bg` `#080F0B` (near-black green), `--card` `#111A15`,
  `--soft` `#19241E`, bright green `--accent` `#4CD685` with dark `--on-accent` `#052012`,
  `--text` `#F3F7F4`, `--muted` `#A2B3A8`. Cards get a faint inner ring in the shadow.
- Pill buttons (`.btn` radius 999, `.btn.icon` round), pill search fields, inputs radius 14,
  page `h1` 32 px / 800.
- New shared classes: `.card-title` (small grey title), `.big-num` (30 px number + muted unit),
  `.mini-ring`, `.ring-bg`, `.sparkline`, `.legend-list`, `.leaf`, `.photo-row`, `.insight-card`,
  `.bubble` (coach chat). The shell, dashboard and analytics layout classes are global too
  (component style budget is 4 kB).

**Shell** (`app.html`)
- Sidebar (white, ≥ 900 px): logo, icon + label links. Users: Home, Add meal, Analytics, History,
  Dishes, Recommendations (badge), AI Coach (`/dashboard#coach`), Profile. Nutritionists: My clients,
  Recommendations, Dishes, Search, Profile.
- At the bottom of the sidebar (users) a dark green AI coach card with a faint ram's horn, linking
  to the coach.
- Top bar: pill search "Search dishes, meals, nutritionists…" → `/search?q=` (the search page reads
  `q`); bell with the unread count (users) → Recommendations; avatar menu with EN/RU/KZ, Dark mode,
  Profile, Log out (closes on outside click, Escape, navigation).
- Under 900 px: no sidebar; top bar with logo, search icon, bell, avatar. Users keep the bottom tab
  bar (Home, Analytics, round "+", Dishes, Profile); nutritionists get a menu button that opens
  the sidebar as a panel.
- Router `anchorScrolling` is on, so `#coach` scrolls to the coach card.

**Dashboard**
- Hero: date, big greeting headline, subline + kcal left/over, "Track your meal →" pill; on the
  right a big round food photo (Dish.image of `greek_salad`, else `caesar_salad`, else a soft green
  bowl placeholder); three small leaves.
- Three cards: Today's calories (number / goal, % ring, 7-day sparkline), Macros (SVG donut +
  legend with %), Water (`GET /api/water/?date=`; the card is hidden until that endpoint exists).
- Today's meals photo cards (as in v2), weekly bar chart, and the **AI coach card** (`id="coach"`):
  intro bubble, three quick questions, input → `POST /api/ai/coach/`. Any error (endpoint missing,
  503) shows a calm "not available right now" bubble; the rest of the page is unaffected.

**Analytics**
- 1W / 1M / 3M (7 / 30 / 90 days). Data from my meals list (`ApiService.mealsSince`, page by page)
  + the goal, because `meals/weekly/` stops at 31 days and has no protein.
- Nutrition trend: calories (green, gradient fill) and protein (saffron, right axis), dashed goal line.
- Your progress: ring with % of logged days within the goal + trophy line.
- Top foods: the 5 most logged dishes as photos. Macros donut. Green "AI insights" card → coach.

**Other pages** keep their layout and get the new look from the shared classes
(cards, pills, chips, page titles). Dishes, Add meal and Profile keep their v2 features
(photo cards, category chips, all pages loaded, result card over the photo, settings list).
