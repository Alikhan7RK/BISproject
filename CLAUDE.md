# CLAUDE.md — NutriScan

Smart nutrition app with AI food photo recognition. Team final project for the
**Basics of Information Systems** course (KBTU, fall 2026). Official topic: "An intelligent
system for personalized nutrition recommendations". Two students: Alikhan Ryskulov and
Nurasyl Nurgazin. The project is graded at an offline presentation + live demo, so **a working,
stable demo matters more than clever code**. Both students must be able to explain every part.

## Current sprint (read first)

**Defense: Wednesday 9 December 2026, 16:10. Feature freeze: Tuesday 8 December, 22:00.**
We are upgrading the look and adding onboarding, health profile, water/weight/streak and a
Gemini AI coach. Everything is in:

- `docs/UPGRADE_PLAN.md`: what we build, data model, **API contract**, who does what.
- `docs/DESIGN.md` + `docs/design/*.dc.html`: the approved design (light + dark).
- `docs/HANDOFF_NURASYL.md`: Nurasyl's tasks (backend). `docs/PROMPTS_ALIKHAN.md`: Alikhan's (frontend).

**Split:** Alikhan = `frontend/` + i18n JSON files. Nurasyl = `backend/` + all migrations.
Don't edit the other person's area without asking; that is how we avoid merge conflicts.
If a task needs a change on the other side, write it down and tell them.
When unsure whether something fits before Wednesday: choose the simpler, safer option.

## What the app does

A user photographs a meal → our trained CNN recognizes the dish → the user confirms
it → calories and macros go into the daily log and are compared with a personal goal.
A nutritionist sees their clients' logs and writes recommendations. An admin manages
everything in the admin panel.

## Exam requirements (every change must keep these working)

| Requirement | Where it lives |
|---|---|
| 5+ functionalities | auth, profile + goal, AI recognition, meal log, dashboard, history, recommendations, nutritionist clients |
| Multilanguage (2+ languages, consistent UI) | `frontend/public/i18n/{en,ru,kk}.json` via ngx-translate; dish names `name_en/ru/kk` |
| Search over 2–3 entity types | `GET /api/search/?q=` → dishes, my meals, nutritionists; also `?search=` on lists |
| Admin panel: CRUD + role-based access | Django Admin (jazzmin theme) at `/admin/`; roles on `User.role` |
| 3+ actors | User, Nutritionist, Admin |
| ER diagram with 5+ entities, PK/FK | User, DishCategory, Dish, Meal, NutritionGoal, Recommendation, MealPlanEntry (+ HealthProfile, FoodRestriction, HealthCondition, WeightLog, WaterLog after the sprint) |

**Every new UI string must be added to all three translation files** (en, ru, kk).
Never hardcode user-visible text in templates.
`npm run check:i18n` (also runs before `npm run build`) fails if a file is invalid JSON,
the key sets differ, or a value is empty.
**Never inject `LanguageService`/`TranslateService` into `AuthService`**: the HTTP interceptor
injects `AuthService`, and that cycle stops `en.json` from loading (the UI shows raw keys).

## Tech stack

- **Backend:** Django 6 + Django REST Framework, SimpleJWT auth, django-filter,
  django-cors-headers, jazzmin, SQLite (dev). Python 3.12+.
- **ML:** PyTorch + torchvision, ResNet-18 fine-tuned in Google Colab on 28 classes:
  20 from Food-101 + 8 local dishes from the Central Asian Food Dataset, CAFD (plov, manty,
  baursak, beshbarmak, lagman, shashlik, samsa, doner). Django only runs predictions (CPU).
- **Frontend:** Angular 20, standalone components, signals, new control flow
  (`@if`, `@for`), ngx-translate, Chart.js. No NgModules.
- **LLM (sprint):** Google Gemini via the `google-genai` SDK, called **only from Django**
  (`backend/ai/`), key in `backend/.env` as `GEMINI_API_KEY` (+ `GEMINI_MODEL`). Our own CNN
  stays the main recognizer; Gemini is the second opinion and the AI coach. If Gemini fails,
  the app must still work (503 → calm message, manual choice).

## Project layout

```
backend/
  config/            settings.py (reads .env), urls.py
  accounts/          custom User (role, preferred_language, nutritionist FK), JWT auth, /api/auth/*
  nutrition/         DishCategory, Dish, Meal, NutritionGoal, Recommendation, MealPlanEntry + API + admin
                     /api/plan/ (week of entries, log/, summary/, ai/)
    barcode.py       GET /api/barcode/<code>/ (our DB, then Open Food Facts), POST <code>/add/ (from OFF),
                     POST /api/barcode/add/ (typed in by the user); see "Barcode scanning" below
    management/commands/seed_demo.py   demo users + 29 dishes (28 model classes + blini, manual only) + meals
  ml/
    predictor.py     loads weights once (singleton), predict(image) -> top-3 labels
    views.py         POST /api/ml/recognize/, GET /api/ml/status/
    weights/         food_model.pth + classes.json (in git on purpose, ~43 MB; old *_v1 files are not)
    notebooks/train_food_model.ipynb   Colab training notebook
    apps.py          loads the model in a background thread at runserver start (warm-up)
  ai/
    gemini.py        the ONLY Gemini caller: model chain (GEMINI_MODEL + GEMINI_FALLBACK_MODEL list), total
                     time budget (coach 15 s, recognize 20 s, 10 s per request), retry on 503, models with a
                     used-up daily quota are skipped until 00:00 Pacific (free tier = 20 requests/day/model)
    prompts.py       recognize prompt + JSON schema, coach system prompt (today's meals, goal, language)
    basic_coach.py   rule-based coach answer (source "basic") when every Gemini model fails
    planner.py       "Plan my day with AI": Gemini picks dish ids + grams from OUR catalog (strict JSON),
                     rule-based plan (BASIC_POOLS) without Gemini; fills only the empty meals of a day
    views.py         POST /api/ai/recognize/ (is_food + EN/RU/KZ names + values + matched_dish),
                     POST /api/ai/dishes/ (save a Gemini answer as a Dish in "Other"), POST /api/ai/coach/ (20/day)
                     POST /api/ai/label/ (photo of a nutrition label -> numbers for the "Add this product" form)
  chat/              Message (user <-> THEIR nutritionist; chat_partners() reuses my_clients(), others get 404)
                     /api/chat/threads/, /api/chat/<id>/messages/?after=<id>, /api/chat/unread_count/
frontend/
  src/app/core/      models.ts (API types), api.service.ts (ALL HTTP calls), auth.*, language.service.ts
  src/app/pages/     one folder per page, single-file standalone components
  src/app/core/barcode-decoder.ts   barcode pipeline: BarcodeDetector -> ZXing (guide box x2, full frame, turns)
  src/app/core/gtin.ts               validateGtin() check digit + BarcodeConfirmer ("read twice"), tests in gtin.spec.ts
  src/app/pages/add-meal/barcode-result.ts   product card / "Edit number" / unknown product form (right column)
  src/app/shared/chat-panel.ts   chat bubbles + 5 s polling, used by /messages and /clients/:id#chat
  public/i18n/       en.json, ru.json, kk.json
docs/                prompts and notes
```

## How the ML part works (keep it this way)

1. Model is trained **only in Colab** (`backend/ml/notebooks/train_food_model.ipynb`).
2. Colab exports `food_model.pth` (state_dict) and `classes.json` → copied to `backend/ml/weights/`.
3. `FoodPredictor.get()` loads the model once per process; `torch` is imported lazily so the
   backend runs without torch installed (endpoint then returns 503 with a clear message).
4. `POST /api/ml/recognize/` returns top-3 `{label, confidence, dish}`; `dish` is matched by
   `Dish.ml_label`. **Nothing is saved there** — the frontend saves via `POST /api/meals/`
   after the user confirms.
5. **The architecture (`resnet18` + new `fc`) and the test preprocessing
   (Resize 224×224, ImageNet mean/std) must be identical in the notebook and `predictor.py`.**
   If you change one, change the other.
6. Every name in the notebook's `CLASSES` must have a `Dish` with the same `ml_label` in
   `seed_demo.py`. `CLASSES = FOOD101_CLASSES + CUSTOM_CLASSES` (20 + 8 = 28). `predictor.py`
   reads the number of classes from `classes.json`, so adding a class never needs a backend
   code change. A dish may exist without a class (blini): it is then manual choice only.
7. The 8 local classes come from the **Central Asian Food Dataset (CAFD)** by ISSAI, Nazarbayev
   University (Hugging Face `issai/Central_Asian_Food_Dataset`, downloaded inside Colab).
   `CAFD_CLASSES` in the notebook maps our class → CAFD folders and merges variants
   (e.g. `lagman` ← `lagman-fried`, `lagman-w-soup`, `lagman-wo-soup`). CAFD's own split is used:
   `train/` for training, `val/` + `test/` for testing; each class is capped at 750 training
   images (fixed seed); broken images are skipped. A `WeightedRandomSampler` makes smaller
   classes appear as often as the 750-image ones.
8. **CAFD license is CC BY-NC 4.0: non-commercial only, attribution required.** Cite on slides
   and in docs: Karabay, A., Bolatov, A., Varol, H. A., & Chan, M.-Y. (2023). A Central Asian
   Food Dataset for Personalized Dietary Interventions. Nutrients, 15(7), 1728.
   https://doi.org/10.3390/nu15071728. Do not commit the dataset.
9. Optional own photos: `USE_OWN_PHOTOS = True` + `OWN_CLASSES` in the notebook reads
   `kz_food.zip` (`kz_food/<class_name>/*.jpg`, ~100–150 photos, split 80/20) for dishes no
   dataset has, e.g. blini. Off by default.
10. To retrain: run all notebook cells → replace `food_model.pth` and `classes.json` in
    `backend/ml/weights/` → `python manage.py seed_demo` → restart Django.

## Barcode scanning (packaged food)

Add meal → frame switch **Photo | Camera | Barcode**. One camera stream at a time.
1. **Reading** (`core/barcode-decoder.ts`, every ~200 ms): browser `BarcodeDetector` if it supports
   the formats, then ZXing (TRY_HARDER) on the guide box x2, the full frame and the box turned 90°.
   Still photos ("Photo of barcode", uploaded image) also try the full image turned 90/180/270°.
2. **No false reads** (`core/gtin.ts`): a code counts only with a correct check digit
   (`validateGtin`: EAN-13, EAN-8, UPC-A, UPC-E, GTIN-14; CODE_128 only if 12+ digits). Live camera:
   the SAME code must be read twice in a row within 1.5 s ("Hold still…"). An 8-digit code waits
   700 ms more in case a 12/13-digit one appears (8-digit reads are often a part of a bigger code).
   The read number is always shown with "Edit number".
3. **Lookup** (`backend/nutrition/barcode.py`): our `Dish.barcode` first (works offline), then Open
   Food Facts (5 s timeout, User-Agent "NutriScan/1.0 (student project)", UPC-A also tried as 13 digits
   with a leading 0; answers cached in memory). 404 `{found: false, code}`, 503 `{found: false,
   error: "lookup_unavailable"}`, never 500. Saved products go to the category "Packaged products".
4. **Unknown product**: "Add this product" (name, kcal/P/F/C per 100 g, portion → `POST /api/barcode/add/`)
   or "Read the label with AI" (`POST /api/ai/label/` → Gemini fills the form, the user checks and saves).
   Gemini failed / quota out → "AI is busy, please fill the numbers manually", the form stays open.
5. DevTools console lines start with `[barcode]` / `[camera]`: resolution, every read, why frames fail.
   Test codes: Nutella `3017620422003`, Coca-Cola `5449000000996`, unknown `4870204390551`.

## Commands

```bash
# backend (from backend/)
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
pip install -r requirements-ml.txt                      # only for the AI feature
cp .env.example .env                                    # then add GEMINI_API_KEY (ask Alikhan)
python manage.py migrate
python manage.py seed_demo                              # logins: admin/admin12345, nutri/nutri12345, editor/editor12345, demo/demo12345
python manage.py runserver                              # http://localhost:8000, admin at /admin/
python manage.py test                                   # run after every backend change

# frontend (from frontend/)
npm install
npx ng serve                                            # http://localhost:4200
npx ng build                                            # must pass with no errors
```

## Conventions

- **Backend**
  - API under `/api/`. Auth: `Authorization: Bearer <access>` (JWT). Everything requires login
    except register/login.
  - Users only ever see **their own** meals/goal; nutritionists only see **their own clients**.
    Filter in `get_queryset`, never trust ids from the client.
  - Self-registration always creates `role=user`; roles are changed only by an admin.
  - Search on dishes uses `Dish.search_index` (lowercased names) because SQLite's `LIKE`
    ignores case only for Latin letters. Lowercase the search term before filtering.
  - New model → register it in `admin.py` with `list_display`, `search_fields`, `list_filter`.
  - New endpoint → add a test in the app's `tests.py`. Keep `python manage.py test` green.
  - After changing models: `python manage.py makemigrations` and commit the migration.
- **Frontend**
  - All HTTP calls go through `core/api.service.ts`; types in `core/models.ts`.
  - Standalone components with inline templates, `signal()` for state, `inject()` for DI.
  - Follow `docs/DESIGN.md`: CSS variables in `src/styles.scss` (light + dark via
    `html[data-theme]`), never raw hex colours in components. Reuse the shared classes.
  - Show dish/category names with `lang.localName(obj)` so they follow the selected language.
  - Check every UI change in the browser in light and dark mode and in EN/RU/KZ.
    Mobile-friendly is nice, not required.
- **General**
  - Explain non-obvious code with short comments — both students must be able to defend it.
  - Never commit `.env`, `db.sqlite3`, `media/`, API keys or datasets. The current model weights
    (`food_model.pth`, `classes.json`) are committed on purpose so both laptops can run the AI.
  - Workflow: `git checkout main && git pull`, a feature branch, small commits
    (`feat(meals): ...`, `fix(i18n): ...`), push, Pull Request, merge.
  - Claude Code cannot see the browser: the human tests every change before committing.

## Known pitfalls (learned the hard way)

- **Raw translation keys** (UI shows `nav.clients`): caused by injecting `LanguageService` or
  `TranslateService` (or anything that injects them, e.g. a new ThemeService that uses them)
  into `AuthService`. The interceptor injects `AuthService` and `TranslateService` loads
  `en.json` while being created. The interceptor also skips non-API requests like `/i18n/*.json`.
- **Chart.js axes:** defining your own x axis replaces the default one; a hidden extra axis once
  cut the bars off. The goal line is drawn by a small `afterDatasetsDraw` plugin.
- **SQLite + Cyrillic search:** case-insensitive search doesn't work for Cyrillic, so search uses
  the lowercase `search_index` field and a lowercased term.
- **Time zones:** backend uses Asia/Almaty for "today"; the frontend must not use
  `toISOString()` for today's date (UTC shows yesterday between 00:00 and 05:00).
- **Model in memory:** restart Django after replacing weights.
- `test_recognize_without_model_returns_503` mocks the model, so it passes with or without weights.

## Demo script (what must always work)

1. Register a new user live → onboarding (goal, focus, sex, body, activity, gluten restriction)
   → "Your plan" with calculated calories → dashboard.
2. Log in as `demo` → dashboard: hero with calories ring, streak, water, weight, today's plate.
3. Add meal → upload a prepared photo (`demo_photos/`) → "Plov 86%" → confirm → dashboard updates.
   Samsa photo → gluten warning. Hard photo → "Not sure" → Gemini second opinion.
4. Add meal → Barcode → type or scan Coca-Cola `5449000000996` → product card (Open Food Facts) →
   Add → confirm with portion → saved. Type the unknown `4870204390551` → "We don't know this product
   yet" → "Read the label with AI" with a label photo (or "Add this product") → save → confirm.
   Scan it again → found instantly "From our catalog".
5. AI coach: "What should I eat for dinner?" → answer that respects the restriction.
6. Switch EN → RU → KZ and light → dark: whole UI changes, dish names and units too.
7. Search "пиц" / "pizza" → dishes, my meals, nutritionists.
8. Log in as `nutri` → My clients → `demo` → meals by day, Health card → write a recommendation.
9. `/admin/` as `admin` → CRUD on dishes/users, role filter, groups with permissions.

Backup plan: if the internet or Gemini fails, skip step 5 and the second opinion: our own CNN
and everything else work offline. Barcodes: products already saved (our DB) work offline, Open Food
Facts and "Read the label with AI" need internet ("Add this product" by hand always works). A recorded backup video of the full demo is kept on both laptops.

## Open TODOs

Sprint (see `docs/UPGRADE_PLAN.md` for details):
- [ ] Admin panel polish: groups + permissions, thumbnails, icons (Nurasyl)
- [ ] Restyle to the new design + dark/light (Alikhan)
- [ ] Health profile, restrictions, conditions, plan calculation + onboarding UI
- [ ] Water, weight, streak
- [x] Gemini: AI coach + second opinion (backend; add restrictions/conditions to the coach prompt
      when HealthProfile lands, see TODO in `ai/prompts.py`)
- [ ] Presentation (15 pts), Use-Case + ER diagrams, docs/DEMO.md, backup video

Done: 28-class model (90.2% test accuracy) installed and tested with real photos; weekly chart;
clients page; profile with avatar, nutritionist and saved language; manual dish choice + 503
message; role-based navigation.

After the defense (future work): history filters + pagination, JWT refresh, model v3 with more
classes, real-time chat (WebSockets instead of polling).
