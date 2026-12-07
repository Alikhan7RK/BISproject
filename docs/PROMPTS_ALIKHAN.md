# Alikhan: your Claude Code prompts for the upgrade sprint

You do the **frontend** (`frontend/`) and the i18n JSON files. Nurasyl does the backend.
Plan, data model and API contract: `docs/UPGRADE_PLAN.md`. Look: `docs/DESIGN.md` and
`docs/design/*.dc.html`.

For each task: `git checkout main && git pull && git checkout -b feat/<name>`, paste the prompt,
press **Shift+Tab** (plan mode) for big ones, read the plan, approve, then **check it in the
browser** in light + dark and EN/RU/KZ, `npm run build`, commit, push, PR, merge.

## 1. Restyle the whole app (Mon evening, the biggest visual win)

```
Read CLAUDE.md, docs/DESIGN.md and the three mockups in docs/design/ (Main, AddMeal, Onboarding
.dc.html: they are reference markup, read the inline styles and the colour objects in
renderVals(); do not copy the {{ }} / sc-for runtime syntax).
Restyle the Angular app to this design WITHOUT changing any behaviour or API call:
1. src/styles.scss: the CSS variables from DESIGN.md for light and dark
   (html[data-theme="dark"]), Bricolage Grotesque + Inter from Google Fonts in index.html,
   new .card / .btn / inputs / chips, reduced-motion rules.
2. A ThemeService (signal, saved in localStorage, default = system preference) and the Dark mode
   switch in the menu. Do NOT inject it or LanguageService into AuthService (see pitfalls).
3. App shell: side menu like the mockup (logo with the ram's-horn mark, nav, unread badge,
   EN/RU/KZ segmented control, dark switch); on narrow screens a top bar.
4. Dashboard: hero card (greeting, date, kcal left, "Snap a meal", calorie ring with protein /
   carbs / fat arcs as SVG, macro bars) and "Today's plate" timeline with dish tiles, from the
   data we already have. Keep the weekly Chart.js chart but restyle it with the theme colours.
5. Restyle every other page (login, register, add meal, history, dishes, search, profile,
   recommendations, clients, client detail) with the same cards, buttons and spacing.
Every new string into en/ru/kk. Run npm run build. List what you changed per page.
```

## 2. Onboarding (Tue morning, after Nurasyl's task 2 is merged, or mock it)

```
Build /onboarding exactly like docs/design/Onboarding.dc.html, using the API in
docs/UPGRADE_PLAN.md (restrictions/, conditions/, profile/plan-preview/, PUT profile/health/,
onboarding_completed on auth/me/). 7 steps + "Your plan", progress bar, Back/Next/Skip,
big step number, option cards (radio vs multi-select; "None"/"Prefer not to say" clear the others).
After register, and after login when onboarding_completed is false, go to /onboarding.
Add a "Health & plan" section on the profile page to edit the same data.
Add-meal: if the recognize response has warnings, show the warning box from the AddMeal mockup.
Client detail (nutritionist): a "Health" card from clients/<id>/health/.
Types in models.ts, calls in api.service.ts, all strings in en/ru/kk.
```

## 3. Dashboard v2 (Tue midday)

```
Connect the dashboard to water/, weight/ and streak/ from docs/UPGRADE_PLAN.md, like
docs/design/Main.dc.html: streak card (7 days, flame + count), water card (10 glasses you tap,
each 250 ml, POST water/), weight card (SVG sparkline from weight/?days=14 and a small
"log weight" input). The hero shows kcal left from the summary endpoint.
Empty states must look good for a new user. All strings translated.
```

## 4. AI coach + Gemini second opinion (Tue afternoon)

```
1. Dashboard: AI coach card like the mockup: chat bubbles, 3 quick-question chips
   ("What should I eat for dinner?", "Is my day balanced?", "Healthy Kazakh dishes"), input,
   loading dots, POST ai/coach/. If it returns 503 show a calm translated message.
2. Add meal: restyle like docs/design/AddMeal.dc.html (scanner frame with saffron corners and
   the scan line while recognizing, top-3 cards, portion −/+ with live kcal/macros, meal type
   chips). When the best confidence < 0.6, show "Not sure" and a button
   "Ask Gemini for a second opinion" (POST ai/recognize/). Show its answer as a 4th card
   marked "Gemini". If matched_dish is null, offer to pick a dish manually.
   "Choose manually" is always there. Hide barcode and voice buttons (not built).
All strings translated, npm run build.
```

## 5. Feature freeze (Tue 22:00) → demo check

```
Feature freeze. Do a full demo check: run backend tests and npm run build, walk through the
demo script in CLAUDE.md in light and dark and EN/RU/KZ, list anything broken, untranslated
or ugly. Write docs/DEMO.md: click-by-click steps, what to say at each step, and the backup plan
if Gemini or the internet fails. Fix only small issues and ask me before anything big.
```
