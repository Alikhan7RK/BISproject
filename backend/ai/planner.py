"""
"Plan my day with AI" (POST /api/plan/ai/): plans ONE day from OUR Dish catalog.

1. Gemini (the same model chain, time budget and fallbacks as the coach, see gemini.py) picks
   dishes by id + grams and answers with strict JSON (PLAN_SCHEMA). We check every item:
   unknown dish id, wrong meal type or crazy grams are dropped.
2. Without Gemini (no key, quota used up, busy, unreadable answer, daily limit reached) a
   rule-based plan: for each meal a dish from a small pool (BASIC_POOLS), portion scaled to fit.

Only meal types that are still EMPTY that day are filled; whatever the user planned stays.
The calories left for the day (goal - already planned) are split by MEAL_SHARES.
The caller (nutrition/views.py) saves the result as MealPlanEntry rows.
"""

import json
from datetime import date

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone

from nutrition.models import Dish, MealPlanEntry, NutritionGoal

from . import gemini

MEAL_TYPES = ("breakfast", "lunch", "dinner", "snack")
# Share of the day's calories for each meal (sums to 1)
MEAL_SHARES = {"breakfast": 0.25, "lunch": 0.35, "dinner": 0.30, "snack": 0.10}
MIN_KCAL_TO_PLAN = 150  # fewer kcal left for the day: nothing sensible to add
MAX_ITEMS_PER_MEAL = 2  # Gemini may add e.g. a salad or a drink to the main dish
GRAMS_MIN, GRAMS_MAX = 20, 800  # one planned portion from Gemini
GRAMS_STEP = 10  # portions are rounded to 10 g (looks natural: 280 g, not 283 g)
MAX_TOTAL_FACTOR = 1.6  # Gemini's plan above 160% of the calories left: we don't trust it
PLAN_MAX_TOKENS = 1500  # JSON answer + thinking on models that need "low"
AI_PLANS_PER_DAY = 10  # Gemini plans per user per day (protects the free-tier quota), then basic

# Rule-based plan: dishes that make sense for each meal (ml_label), local dishes first.
# A dish that is not in the catalog is simply skipped.
BASIC_POOLS = {
    "breakfast": ["omelette", "blini", "pancakes", "deviled_eggs", "french_toast", "cheese_plate", "waffles"],
    "lunch": ["lagman", "plov", "shorpa", "manty", "beshbarmak", "pho", "caesar_salad"],
    "dinner": ["shashlik", "grilled_salmon", "manty", "steak", "kuyrdak", "sashimi", "chicken_curry"],
    "snack": ["kurt", "airan_katyk", "irimshik", "edamame", "hummus", "baursak", "greek_salad"],
}
# Basic plan: allowed portion = 60%..150% of the dish's usual portion
BASIC_PORTION_RANGE = (0.6, 1.5)
BASIC_TOLERANCE = 0.25  # a dish within ±25% of the meal's calories is "good enough"
SKIP_CATEGORIES = ("Drinks", "Desserts")  # when a pool is empty, any dish except these

PLAN_SYSTEM = (
    "You are NutriScan's meal planner. You only choose dishes from the catalog in the message, "
    "by their id. Answer only with JSON."
)

# JSON schema Gemini must follow
PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "meal_type": {"type": "string", "enum": list(MEAL_TYPES)},
                    "dish_id": {"type": "integer"},
                    "grams": {"type": "integer"},
                },
                "required": ["meal_type", "dish_id", "grams"],
            },
        },
    },
    "required": ["items"],
}


class NothingToPlan(Exception):
    """The day is already full (every meal planned or the goal reached). Message is shown to the user."""


def _kcal(dish, grams) -> float:
    return float(dish.calories) * grams / 100


def _round_grams(grams) -> int:
    return max(GRAMS_STEP, int(round(grams / GRAMS_STEP)) * GRAMS_STEP)


def day_targets(user, day: date):
    """
    What is left to plan on `day`: {meal_type: kcal} for every EMPTY meal type, plus the
    entries already planned and the goal. Raises NothingToPlan.
    """
    goal, _ = NutritionGoal.objects.get_or_create(user=user)
    planned = list(MealPlanEntry.objects.filter(user=user, date=day).select_related("dish"))
    empty = [t for t in MEAL_TYPES if not any(e.meal_type == t for e in planned)]
    if not empty:
        raise NothingToPlan("Every meal of this day is already planned.")
    kcal_left = goal.daily_calories - sum(e.calories for e in planned)
    if kcal_left < MIN_KCAL_TO_PLAN:
        raise NothingToPlan("The plan for this day already reaches your calorie goal.")
    shares = sum(MEAL_SHARES[t] for t in empty)
    targets = {t: round(kcal_left * MEAL_SHARES[t] / shares) for t in empty}
    return targets, planned, goal


def plan_day(user, day: date):
    """
    Returns (items, source): items = [(meal_type, dish, grams), ...] for the empty meals of `day`,
    source = "gemini" or "basic". Nothing is saved here. Raises NothingToPlan.
    """
    targets, planned, goal = day_targets(user, day)
    used = {e.dish_id for e in planned}  # don't plan the same dish twice in one day

    items = []
    if _ai_allowed(user):
        try:
            items = gemini_plan(day, targets, planned, goal)
        except gemini.GeminiUnavailable as exc:
            gemini.logger.warning("Meal plan falls back to the basic plan: %s", exc)
        except (ValueError, KeyError, TypeError) as exc:  # not JSON / not the agreed fields / no valid item
            gemini.logger.warning("Gemini meal plan could not be used (%s), basic plan instead", exc)
    if items:
        # Gemini left a meal empty: the basic plan fills just that one
        missing = {t: kcal for t, kcal in targets.items() if not any(i[0] == t for i in items)}
        used |= {dish.id for _, dish, _ in items}
        return items + basic_plan(day, missing, used), "gemini"
    return basic_plan(day, targets, used), "basic"


def _ai_allowed(user) -> bool:
    """Gemini only with a key and while the user's daily AI plan limit is not reached."""
    if not settings.GEMINI_API_KEY:
        return False
    key = f"plan-ai:{user.id}:{timezone.localdate().isoformat()}"
    cache.add(key, 0, timeout=24 * 60 * 60)
    return cache.incr(key) <= AI_PLANS_PER_DAY


def plan_prompt(day, targets, planned, goal, catalog) -> str:
    """The user message for Gemini: goal, what is already planned, what to fill, and the catalog."""
    planned_lines = [
        f"- {e.meal_type}: {e.dish.name_en}, {e.portion_grams} g, {round(e.calories)} kcal" for e in planned
    ] or ["- nothing yet"]
    target_lines = [f"- {t}: about {kcal} kcal" for t, kcal in targets.items()]
    catalog_lines = [
        f"{d.id} | {d.name_en} | {d.category.name_en} | {float(d.calories):g}, {float(d.protein):g}, "
        f"{float(d.fat):g}, {float(d.carbs):g} | {d.default_portion_grams}"
        for d in catalog
    ]
    return f"""Plan the meals of {day.isoformat()} for one person.
Goal: {goal.get_goal_type_display()}, {goal.daily_calories} kcal per day, protein {goal.daily_protein} g,
fat {goal.daily_fat} g, carbs {goal.daily_carbs} g.
Already planned that day (keep it, do not repeat these dishes):
""" + "\n".join(planned_lines) + """
Fill ONLY these meal types, close to these calories:
""" + "\n".join(target_lines) + f"""
Rules:
- Use only dish ids from the catalog below. 1 or {MAX_ITEMS_PER_MEAL} dishes per meal type.
- grams = a realistic portion in grams ({GRAMS_MIN}-{GRAMS_MAX}).
- Breakfast is breakfast food, a snack is small. Make the day balanced and varied: enough protein,
  not only desserts or fast food. Prefer Kazakh & Central Asian dishes when they fit.
Catalog (id | name | category | per 100 g: kcal, protein g, fat g, carbs g | usual portion g):
""" + "\n".join(catalog_lines)


def gemini_plan(day, targets, planned, goal):
    """Asks Gemini and returns only the valid items. Raises GeminiUnavailable or ValueError."""
    catalog = list(Dish.objects.select_related("category").order_by("category__name_en", "name_en"))
    text = gemini.generate(
        plan_prompt(day, targets, planned, goal, catalog),
        system=PLAN_SYSTEM,
        max_tokens=PLAN_MAX_TOKENS,
        budget_s=settings.GEMINI_PLAN_BUDGET_S,
        json_schema=PLAN_SCHEMA,
    )
    answer = json.loads(text)
    return check_items(answer["items"], targets, {d.id: d for d in catalog}, {e.dish_id for e in planned})


def check_items(raw_items, targets, dishes_by_id, used_ids):
    """Gemini's items -> [(meal_type, dish, grams)]: only known dishes and empty meal types."""
    items, per_meal, used = [], {}, set(used_ids)
    for raw in raw_items:
        meal_type = raw.get("meal_type")
        dish = dishes_by_id.get(raw.get("dish_id"))
        if meal_type not in targets or dish is None or dish.id in used:
            continue
        if per_meal.get(meal_type, 0) >= MAX_ITEMS_PER_MEAL:
            continue
        grams = _round_grams(min(max(int(raw.get("grams") or 0), GRAMS_MIN), GRAMS_MAX))
        items.append((meal_type, dish, grams))
        per_meal[meal_type] = per_meal.get(meal_type, 0) + 1
        used.add(dish.id)
    if not items:
        raise ValueError("no valid item in the answer")
    total = sum(_kcal(d, g) for _, d, g in items)
    if total > MAX_TOTAL_FACTOR * sum(targets.values()):
        raise ValueError(f"plan has {round(total)} kcal, far above the {sum(targets.values())} kcal left")
    return items


def basic_plan(day, targets, used_ids):
    """
    Rule-based plan: for each meal one dish from BASIC_POOLS whose scaled portion is close to the
    meal's calories. The pool is rotated by the date, so Monday and Tuesday get different dishes.
    """
    used = set(used_ids)
    all_dishes = list(Dish.objects.select_related("category"))
    by_label = {d.ml_label: d for d in all_dishes if d.ml_label}
    items = []
    for meal_type, target in targets.items():
        pool = [by_label[l] for l in BASIC_POOLS[meal_type] if l in by_label and by_label[l].id not in used]
        if not pool:  # a catalog without our usual dishes: any main-ish dish
            pool = [d for d in all_dishes if d.category.name_en not in SKIP_CATEGORIES and d.id not in used]
        if not pool:
            continue
        start = day.toordinal() % len(pool)
        pool = pool[start:] + pool[:start]
        fitted = [(d, _fit_grams(d, target)) for d in pool]
        good = [(d, g) for d, g in fitted if abs(_kcal(d, g) - target) <= BASIC_TOLERANCE * target]
        dish, grams = good[0] if good else min(fitted, key=lambda dg: abs(_kcal(*dg) - target))
        items.append((meal_type, dish, grams))
        used.add(dish.id)
    return items


def _fit_grams(dish, target_kcal) -> int:
    """Portion that gives about target_kcal, kept within 60%..150% of the usual portion."""
    usual = dish.default_portion_grams
    per_100 = float(dish.calories)
    grams = target_kcal / per_100 * 100 if per_100 > 0 else usual
    low, high = BASIC_PORTION_RANGE
    return _round_grams(min(max(grams, usual * low), usual * high))
