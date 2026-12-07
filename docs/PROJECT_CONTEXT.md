# NutriScan — project context

This file briefs another assistant on the project, so it can help without seeing the code.
It reflects the repository as of 7 December 2026 (last commit `215076c`).

## 1. What it is

NutriScan is a nutrition tracker with **AI food photo recognition**. It is the final team project for the
*Basics of Information Systems* course at KBTU (fall 2026). Two students work on it.

The grade comes from an **offline presentation plus a live demo**, so a stable, working demo matters
more than clever code. Both students must be able to explain every part of it at the defense.

The main flow: a user photographs a meal → our CNN suggests the dish → the user confirms or picks
it manually → calories and macros go into the daily log and are compared with a personal goal.
A nutritionist sees their clients' logs and writes recommendations. An admin manages everything
in the admin panel.

## 2. Course requirements (every change must keep these working)

| Requirement | How we meet it |
|---|---|
| 5+ functionalities | auth, profile + goal, AI recognition, meal log, dashboard with weekly chart, history, recommendations, nutritionist clients |
| Multilanguage, consistent UI | English, Russian, Kazakh (`frontend/public/i18n/{en,ru,kk}.json`); dish names stored as `name_en/name_ru/name_kk` |
| Search over 2–3 entity types | `GET /api/search/?q=` returns dishes, my meals and nutritionists; lists also take `?search=` |
| Admin panel: CRUD + role-based access | Django Admin with the jazzmin theme at `/admin/`; roles in `User.role` |
| 3+ actors | User, Nutritionist, Admin |
| ER diagram, 5+ entities with PK/FK | User, DishCategory, Dish, Meal, NutritionGoal, Recommendation |

## 3. Tech stack

- **Backend:** Django 6, Django REST Framework, SimpleJWT, django-filter, django-cors-headers,
  jazzmin, SQLite (dev), Python 3.12+.
- **ML:** PyTorch + torchvision. ResNet-18 pretrained on ImageNet, fine-tuned in **Google Colab**.
  Django only runs predictions on CPU.
- **Frontend:** Angular 20 with standalone components, signals, the new control flow
  (`@if`, `@for`), ngx-translate and Chart.js. No NgModules.

## 4. Project layout

```
backend/
  config/            settings.py (reads .env; TIME_ZONE = Asia/Almaty), urls.py
  accounts/          custom User, JWT auth, /api/auth/*, tests.py
  nutrition/         DishCategory, Dish, Meal, NutritionGoal, Recommendation: models, API, admin, tests.py
    management/commands/seed_demo.py   demo users, 29 dishes, a week of demo meals
  ml/
    predictor.py     loads the model once, predict(image) -> top-3 labels
    views.py         POST /api/ml/recognize/, GET /api/ml/status/
    weights/         food_model.pth + classes.json (NOT in git)
    notebooks/train_food_model.ipynb   Colab training notebook
frontend/
  src/app/core/      models.ts (API types), api.service.ts (all HTTP calls), auth.*, language.service.ts
  src/app/pages/     one folder per page, single-file standalone components
  public/i18n/       en.json, ru.json, kk.json
  scripts/check-i18n.mjs   translation file check
docs/                prompts and notes (this file)
```

## 5. Data model

- **User:** Django user plus `role` (`user` / `nutritionist` / `admin`), `preferred_language`
  (`en` / `ru` / `kk`), `avatar`, `bio`, and `nutritionist` (FK to a user with the nutritionist role).
  Self-registration always creates `role=user`; only an admin changes roles.
- **DishCategory:** `name_en`, `name_ru`, `name_kk`.
- **Dish:** names in three languages, `ml_label` (links a dish to a model class), calories, protein,
  fat and carbs per 100 g, `default_portion_grams`, `image`, and `search_index`.
  `search_index` is all names in lowercase, filled automatically on save, because SQLite ignores
  case only for Latin letters.
- **Meal:** user, dish, `meal_type` (breakfast / lunch / dinner / snack), `portion_grams`, `photo`,
  `ai_confidence` (empty when the dish was picked manually), `note`, `eaten_at`.
  Calories and macros are calculated from the dish and portion, not stored.
- **NutritionGoal:** one per user: goal type (lose / keep / gain), daily calories, protein, fat,
  carbs, weight.
- **Recommendation:** nutritionist, client, title, text, `is_read`, `created_at`.

## 6. API (all under `/api/`, JWT required except register and login)

| Endpoint | Purpose |
|---|---|
| `POST auth/register/`, `POST auth/login/`, `POST auth/token/refresh/` | sign up, get tokens |
| `GET/PATCH auth/me/` | own profile; multipart PATCH for the avatar; includes `nutritionist_detail` |
| `GET auth/nutritionists/?search=` | nutritionists to choose from |
| `GET categories/`, `GET dishes/?search=&category=` | dish catalog |
| `GET/POST/DELETE meals/?date=&search=` | own meals |
| `GET meals/summary/?date=` | one day's totals vs goal |
| `GET meals/weekly/?days=7` | `[{date, calories, goal}]` per day, oldest first, 0 for empty days |
| `GET/PATCH goal/` | own nutrition goal |
| `GET/POST recommendations/?client=`, `POST recommendations/<id>/mark_read/` | users see theirs; nutritionists see and write their own |
| `GET clients/`, `GET clients/<id>/`, `GET clients/<id>/meals/?days=7` | nutritionist only: clients with today's calories vs goal, and their recent meals |
| `GET search/?q=` | dishes, my meals, nutritionists |
| `POST ml/recognize/` (field `photo`), `GET ml/status/` | AI top-3 predictions; nothing is saved here |

## 7. The AI model

- **Current classes: 28.**
  - **20 from Food-101:** pizza, hamburger, french_fries, hot_dog, sushi, ramen, fried_rice, dumplings,
    spaghetti_bolognese, chicken_curry, steak, caesar_salad, greek_salad, pancakes, omelette,
    waffles, ice_cream, chocolate_cake, cheesecake, donuts.
  - **8 local dishes from the Central Asian Food Dataset (CAFD):** plov, manty, baursak, beshbarmak,
    lagman, shashlik, samsa, doner. Several CAFD folders are merged into one class (for example
    three kinds of lagman, five kinds of shashlik).
- **Why CAFD:** the first model (Food-101 only) was confidently wrong on local food, for example
  plov → "pizza 98%". Food-101 has no Kazakh dishes.
- **Training (in the notebook):**
  - CAFD's own split: `train/` for training, `val/` + `test/` for testing.
  - At most 750 training photos per class, matching Food-101's class size.
  - A `WeightedRandomSampler` so smaller classes are seen as often as large ones.
  - Broken images are skipped.
  - The notebook prints accuracy separately for the 8 local classes.
- **Own photos:** an optional path (`USE_OWN_PHOTOS`, `kz_food.zip`) is built in, for dishes no
  dataset has, such as thin blini. It is off by default.
- **Weights:** `backend/ml/weights/` currently holds the 28-class model. The previous 20-class model
  is kept as `food_model_v1.pth` / `classes_v1.json`.
- **Hard rules:**
  - The architecture (resnet18 + new final layer) and the test preprocessing (resize 224×224,
    ImageNet mean/std) must be identical in the notebook and `predictor.py`.
  - Every class name must have a `Dish` with the same `ml_label` in `seed_demo.py`.
  - `predictor.py` reads the number of classes from `classes.json`, so adding a class needs no
    backend code change.
  - A dish may exist without a class (blini): it is then manual choice only.
- **License:** CAFD is **CC BY-NC 4.0, non-commercial only, attribution required.** Cite it on the
  slides: Karabay, A., Bolatov, A., Varol, H. A., & Chan, M.-Y. (2023). *A Central Asian Food
  Dataset for Personalized Dietary Interventions.* Nutrients, 15(7), 1728.
  https://doi.org/10.3390/nu15071728

## 8. What each actor can do (current state)

**User**
- **Dashboard:** today's calories and macros vs goal, today's meals, and a weekly bar chart.
  Bars above the goal are red, and a dashed line shows the daily goal across the full width.
- **Add meal:**
  1. Upload a photo and press Recognize. The button shows a loading state.
  2. The top-3 predictions appear.
  3. If the best confidence is **below 0.6**, nothing is pre-selected and a warning asks the user
     to choose manually.
  4. A "Not right? Choose manually" button is always visible. It opens a catalog search;
     a manually picked dish is saved with empty `ai_confidence`.
  5. If the model is missing (503), a translated "AI model is not ready" message appears and the
     manual search opens.
- **History, dishes, search, recommendations:** history of meals (no date filter yet), the dish
  catalog, search, and the user's recommendations with "mark as read".
- **Profile:** edit name, email, bio, interface language and avatar (image, max 2 MB). Choose a
  nutritionist from a searchable list. Edit the nutrition goal.

**Nutritionist**
- **Navigation:** the menu shows only My clients, Recommendations, Dishes and Search. They land on
  `/clients` after login, and `/dashboard`, `/add-meal` and `/history` redirect there.
- **My clients:** each client with today's calories vs goal.
- **Client page:** the last 7 days of meals grouped by day with daily totals (red above goal),
  a form to write a recommendation, and the list of recommendations sent to that client.
- **Access:** the backend returns 404 for anyone who is not their client. All client views go
  through one function, `my_clients()`.

**Admin**
- Django Admin at `/admin/`: CRUD on everything, with filters such as role.

**Language**
- EN / RU / KZ buttons in the navbar switch the whole UI, including dish names and units
  ("kcal" → "ккал", "g" → "г").
- The choice is saved to the profile, and the saved language is applied at login.

## 9. How to run

```bash
# backend (from backend/)
python -m venv .venv && .venv\Scripts\activate         # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
pip install -r requirements-ml.txt                      # only for the AI feature
cp .env.example .env
python manage.py migrate
python manage.py seed_demo      # logins: admin/admin12345, nutri/nutri12345, demo/demo12345
python manage.py runserver      # http://localhost:8000, admin at /admin/
python manage.py test           # 19 tests, all passing

# frontend (from frontend/)
npm install
npx ng serve                    # http://localhost:4200
npm run build                   # runs the i18n check, then ng build
```

`seed_demo` is safe to run more than once. It gives `demo` meals on each of the last 7 days
(two days above the 1900 kcal goal) and fills only days that have no meals yet.

## 10. Demo script (must always work)

1. Log in as `demo` → the dashboard shows today's calories vs goal and the weekly chart.
2. Add meal → upload a prepared photo → e.g. "Pizza 92%" → confirm → the dashboard updates.
3. Switch EN → RU → KZ: the whole UI changes, including dish names.
4. Search "пиц" / "pizza" → dishes, my meals, nutritionists.
5. Log in as `nutri` → My clients → open `demo` → meals by day → write a recommendation.
6. `/admin/` as `admin` → CRUD on dishes and users, role filter.

## 11. Rules and conventions

- **Translations:** every user-visible string goes into **all three** files (en, ru, kk); nothing
  is hardcoded in templates. `npm run check:i18n` fails on invalid JSON, different key sets or
  empty values. The files currently have 108 keys each.
- **Data access:** users only ever see their own meals and goal; nutritionists only their own
  clients. Filtering happens in `get_queryset` on the backend; ids from the client are never
  trusted.
- **Backend:** every new endpoint gets a test, and `python manage.py test` must stay green. New
  models are registered in `admin.py`, and migrations are committed.
- **Frontend:** all HTTP calls go through `core/api.service.ts`, types live in `core/models.ts`,
  and components are standalone with `signal()` and `inject()`. Shared CSS classes in
  `styles.scss`: `.card`, `.grid`, `.row`, `.btn`, `.muted`, `.error`, `.progress`, `.avatar`.
  Dish names are shown with `lang.localName(dish)`.
- **Code style:** simple code with short comments, because both students must defend it. Small
  commits like `feat(meals): ...`, `fix(i18n): ...`.
- **Never commit** `.env`, `db.sqlite3`, `media/`, model weights or datasets.

## 12. Known pitfalls (learned the hard way)

- **Raw translation keys:** never inject `LanguageService` or `TranslateService` into `AuthService`.
  The HTTP interceptor injects `AuthService`, and `TranslateService` loads `en.json` while it is
  being created. That cycle broke English (the UI showed keys like `nav.clients`). The interceptor
  now also skips non-API requests such as `/i18n/*.json`.
- **Chart.js axes:** defining your own x axis replaces the default one. A hidden extra axis once
  made the bars cut off at the edges. The goal line is now drawn by a small `afterDatasetsDraw`
  plugin instead.
- **SQLite search:** case-insensitive search does not work for Cyrillic in SQLite, so dish search
  uses the lowercase `search_index` field and the search term is lowercased.
- **Time zones:** the backend uses Asia/Almaty for "today". The dashboard still takes today's date
  from the browser in UTC (`toISOString`), so between midnight and 05:00 local time it can show
  the previous day.
- **Tests:** `test_recognize_without_model_returns_503` mocks the model, so it passes whether or
  not weights are installed.

## 13. Open TODOs

- [ ] Test the 28-class model with real photos (weights are installed; `CLAUDE.md` still lists the
      retraining as open). Blini will still be misrecognised until own photos are added.
- [ ] History: date filter and pagination.
- [ ] AI advice: `POST /api/advice/` sends today's meals and goal to an LLM (key in `LLM_API_KEY`).
- [ ] Notifications: badge for unread recommendations.
- [ ] JWT refresh instead of logging out on 401.
- [ ] Presentation: ER diagram, training curves and confusion matrix from Colab, CAFD citation.
