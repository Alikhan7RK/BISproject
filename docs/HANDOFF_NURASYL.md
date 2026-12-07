# Nurasyl: your part of the upgrade sprint

Hi! Defense is **Wednesday 9 Dec, 16:10**. We split the work so we never touch the same files:

- **You: backend** (`backend/`), including every migration.
- **Alikhan: frontend** (`frontend/`), including the i18n JSON files.

Read `CLAUDE.md` (Claude Code reads it automatically), then `docs/UPGRADE_PLAN.md`: it has the
data model and the **API contract** Alikhan is coding against. Don't change the contract without
telling him.

## Setup (once)

```
git checkout main
git pull
cd backend
.venv\Scripts\activate          # or create it: python -m venv .venv
pip install -r requirements.txt -r requirements-ml.txt
python manage.py migrate
python manage.py seed_demo
python manage.py test
```

Add to `backend/.env` (Alikhan sends you the key privately, **never commit it**):
```
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-2.5-flash
```

## How we work

1. For each task: `git checkout main && git pull && git checkout -b feat/<name>`.
2. Paste the prompt below into Claude Code (VS Code, opened on the `BISproject` folder).
   For tasks 2–4 press **Shift+Tab** first (plan mode), read the plan, then approve.
3. `python manage.py test` must be green. Try the endpoints at `/api/...` in the browser's
   DRF page (log in at `/admin/` first or use the frontend).
4. Commit, push, open a Pull Request, tell Alikhan. Merge when it's green.

## Your tasks, in order

### 1. Admin panel polish (exam: 5 points, do it first, ~1.5 h)

```
Read CLAUDE.md and docs/UPGRADE_PLAN.md. Polish the Django admin (jazzmin) for the exam.
The exam asks for "CRUD operations, role-based access, functional and organized layout".
1. A data migration that creates groups "Nutritionists" and "Content managers" with sensible
   model permissions (content managers: CRUD on dishes and categories; nutritionists: view meals,
   CRUD on recommendations). Staff users only see what their group allows. Add a test.
2. List views: photo thumbnails for Dish.image and Meal.photo, useful list_display, list_filter,
   search_fields, date_hierarchy on Meal.eaten_at, list_per_page.
3. User admin: role filter, role shown as a coloured badge, number of meals, the client's
   nutritionist; inline of recommendations.
4. Dish admin: kcal/macros columns, category filter, export selected dishes to CSV action.
5. Jazzmin: site title "NutriScan Admin", our green theme, a Font Awesome icon for each model,
   a welcome text, sensible menu order (Users, Dishes, Meals, Recommendations, ...).
Keep code simple with short comments. Then explain in 5 sentences how role-based access works
here, so I can tell the teacher.
```

### 2. Health profile, restrictions, conditions, plan (~2–3 h)

```
Implement section "Data model changes", "Plan calculation" and these endpoints from
docs/UPGRADE_PLAN.md: restrictions/, conditions/, profile/health/ (GET, PUT), profile/plan-preview/,
clients/<id>/health/, onboarding_completed on auth/me/, and restrictions + warnings in
ml/recognize/.
- New models in the nutrition app (or a new "health" app if cleaner), registered in admin.
- seed_demo: create the 7 restrictions and 6 conditions with EN/RU/KZ names, tag every one of
  the 29 dishes with the restrictions it breaks, give user "demo" a complete health profile
  (male, born 2006, 177 cm, 75 kg, moderate, keep weight, restriction: gluten) and
  onboarding_completed=true. Keep seed_demo safe to run twice.
- calculate_plan() in nutrition/plan.py exactly as in the doc, with unit tests
  (male/female, lose/keep/gain, the safety floor).
- Access rules: own profile only; nutritionist only for own clients via my_clients(); tests.
Run makemigrations, migrate, all tests. Explain the changes simply.
```

### 3. Water, weight, streak (~1 h)

```
Implement WeightLog, WaterLog and the endpoints water/, weight/, streak/ from
docs/UPGRADE_PLAN.md, with tests and admin registration. seed_demo: give "demo" 14 days of
weight going slowly from 75.8 to 75.0 kg, water for the last 7 days, and make sure demo has
meals on 5 days in a row before today so the streak shows 5.
```

### 4. Gemini endpoints (~1.5 h)

```
Add a Django app "ai" with POST /api/ai/recognize/ and POST /api/ai/coach/ exactly as in
docs/UPGRADE_PLAN.md. Use the google-genai SDK (add it to requirements.txt), settings
GEMINI_API_KEY and GEMINI_MODEL from .env (add both to .env.example with empty key).
- recognize: send the photo, ask for strict JSON {name, calories_100g, protein_100g, fat_100g,
  carbs_100g}; try to match name to an existing Dish (search_index); return matched_dish or null.
- coach: system prompt with today's meals, goal, restrictions, conditions, user's language;
  ≤120 words, no diagnoses, never suggest foods that break restrictions, add "not medical advice"
  only when health is discussed.
- 15 s timeout; any error or missing key → 503 {"detail": "..."}; log the error.
- Tests mock the Gemini client (no network). Rate limit: max 20 coach calls per user per day.
```

### 5. Presentation help (Tuesday afternoon)

- **Use-Case diagram:** actors User, Nutritionist, Admin, plus Gemini as an external system.
  At least 10 use cases (register, onboarding, recognize dish, log meal, track water/weight,
  ask AI coach, search, view clients, write recommendation, manage dishes/users).
- **ER diagram** with all 11 entities, PK/FK and relationship lines (draw.io or dbdiagram.io).
- Check that `seed_demo` data looks realistic for the demo.

## If something breaks

- Tests fail after a model change → did you run `makemigrations` and commit the migration?
- `ModuleNotFoundError: google` → `pip install -r requirements.txt` again.
- Merge conflict in a migration → tell Alikhan, don't delete migrations blindly.
- Stuck more than 20 minutes → message Alikhan, move to the next task.
