# Upgrade sprint: Mon 7 Dec → defense Wed 9 Dec, 16:10

Goal: the same working app, but it looks great and does more. **Stability beats features.**
Feature freeze: **Tue 8 Dec, 22:00.** After that only bug fixes, rehearsal and the backup video.

## Who does what (so we never edit the same files)

| | Alikhan | Nurasyl |
|---|---|---|
| Area | **frontend** (`frontend/`), all i18n JSON files | **backend** (`backend/`), all migrations |
| 1 | Restyle the whole app to `docs/DESIGN.md` + dark/light | Admin panel polish (exam: 5 pts) |
| 2 | Onboarding screens + "Your plan" | Health profile, restrictions, conditions (models + API + seed) |
| 3 | Dashboard v2 (ring, timeline, water, weight, streak) | Water, weight, streak API |
| 4 | AI coach card + Gemini fallback on Add meal | Gemini endpoints (`backend/ai/`) |
| 5 | Presentation + demo script | Use-Case + ER diagrams, demo data |

Rule: frontend can start before the backend is ready by coding against the **API contract below**
(mock the response in `api.service.ts` for a moment if needed). Do not change the contract
without telling the other person.

## Cut (not before Wednesday)

Model v3 retraining, barcode scan, meal planner, chat with nutritionist, voice input.
They go on the "Future work" slide. If a button for them exists in the design, hide it.

## Data model changes (new entities for the ER diagram)

```
FoodRestriction   id, code (unique: gluten, dairy, nuts, eggs, seafood, vegetarian, halal),
                  name_en, name_ru, name_kk
HealthCondition   id, code (unique: diabetes, hypertension, cholesterol, digestive, heart, thyroid),
                  name_en, name_ru, name_kk
HealthProfile     id, user (OneToOne → User), sex (male/female), birth_date, height_cm,
                  activity_level (low/moderate/high), focus (JSON list: nutrition/activity/habits/other),
                  target_weight_kg, other_restrictions (text), conditions_private (bool: "prefer not to say"),
                  restrictions (M2M → FoodRestriction), conditions (M2M → HealthCondition),
                  onboarding_completed (bool), updated_at
Dish              + restrictions (M2M → FoodRestriction): restrictions this dish breaks
                  (samsa/baursak/manty/lagman/pizza… → gluten; ice cream/cheesecake → dairy;
                  shashlik/doner… → vegetarian; sushi → seafood; hot_dog → halal)
WeightLog         id, user (FK), date, weight_kg          unique (user, date)
WaterLog          id, user (FK), date, amount_ml           unique (user, date)
```

`NutritionGoal` stays as it is. Onboarding fills it from the plan calculation.
ER diagram: User, HealthProfile, FoodRestriction, HealthCondition, DishCategory, Dish, Meal,
NutritionGoal, Recommendation, WeightLog, WaterLog = **11 entities**.

Privacy: a user sees only their own profile; a nutritionist can read the health profile of
**their own clients only** (same `my_clients()` rule). Nobody else.

## Plan calculation (backend, one function `calculate_plan()` in `nutrition/plan.py`, with tests)

```
age    = full years from birth_date
BMR    = 10*weight + 6.25*height - 5*age + (5 if male else -161)       # Mifflin-St Jeor
TDEE   = BMR * {low: 1.2, moderate: 1.55, high: 1.725}[activity]
kcal   = TDEE - 500 (lose) | TDEE (keep) | TDEE + 300 (gain)
kcal   = max(kcal, 1500 if male else 1200)                              # safety floor
protein_g = weight * (1.6 if lose else 1.2)
fat_g     = kcal * 0.28 / 9
carbs_g   = (kcal - protein_g*4 - fat_g*9) / 4
water_ml  = weight * 33
```
Round everything to whole numbers. Return the inputs too, so the UI can show "BMR × factor".

## API contract

All under `/api/`, JWT required.

| Method + path | Body / query | Response |
|---|---|---|
| `GET restrictions/` | | `[{id, code, name_en, name_ru, name_kk}]` |
| `GET conditions/` | | same shape |
| `GET profile/health/` | | HealthProfile (`restrictions` and `conditions` as lists of codes) or 404 if none |
| `PUT profile/health/` | sex, birth_date, height_cm, weight_kg, target_weight_kg, activity_level, goal_type, focus[], restrictions[codes], conditions[codes], conditions_private, other_restrictions | `{profile, plan}`. Saves the profile, a WeightLog for today and **writes the plan into NutritionGoal**. Sets `onboarding_completed=true` |
| `POST profile/plan-preview/` | same body, nothing saved | `{bmr, factor, tdee, adjust, kcal, protein_g, fat_g, carbs_g, water_ml}` |
| `GET auth/me/` | | + `onboarding_completed` (bool) so the frontend knows where to send the user |
| `GET/POST water/?date=` | POST `{amount_ml}` sets today's total | `{date, amount_ml, goal_ml}` |
| `GET/POST weight/?days=30` | POST `{weight_kg}` for today | `[{date, weight_kg}]` oldest first |
| `GET streak/` | | `{days, logged: [bool × 7, oldest first]}` (a day counts if it has ≥1 meal) |
| `GET clients/<id>/health/` | nutritionist only, own clients | HealthProfile or 404 |
| `POST ml/recognize/` | (exists) | + every prediction's `dish` gets `restrictions: [codes]`, + top-level `warnings: [codes]` = the dish restrictions the user marked |
| `POST ai/recognize/` | multipart `photo` | `{name, calories_100g, protein_100g, fat_100g, carbs_100g, matched_dish \| null, source: "gemini"}`. 503 if no key / error |
| `POST ai/coach/` | `{message}` | `{answer}`. Prompt includes today's meals, goal, restrictions, conditions, language. 503 if no key / error |

Gemini rules: key only in `backend/.env` (`GEMINI_API_KEY`, `GEMINI_MODEL`), SDK `google-genai`,
called only from Django, never from Angular. Timeout ~15 s. Answer in the user's language, ≤ 120
words, never medical diagnoses, never suggest a food that breaks the user's restrictions.
Every Gemini call is mocked in tests (no network in tests).

## Frontend flow

- After register (and after login if `onboarding_completed` is false) → `/onboarding`.
- `/onboarding`: 7 steps exactly as in `docs/design/Onboarding.dc.html`, then "Your plan" from
  `plan-preview`, "Start tracking" → `PUT profile/health/` → `/dashboard`. "Skip" keeps the
  defaults and goes on.
- Profile page gets a "Health & plan" section to edit the same data later.
- Add meal: our CNN first. If top confidence < 0.6 show "Not sure" + button
  "Ask Gemini for a second opinion" (calls `ai/recognize/`). Always keep "Choose manually".
  If `warnings` is not empty, show the warning box before saving.
- Dashboard: as in `docs/design/Main.dc.html`, all numbers from the API.
- Nutritionist client page: a "Health" card (restrictions, conditions or "prefers not to say").
