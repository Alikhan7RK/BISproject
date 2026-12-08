"""Texts we send to Gemini. Kept in one file so they are easy to read and tune."""

from django.utils import timezone

from nutrition.models import Meal, NutritionGoal

LANGUAGE_NAMES = {"en": "English", "ru": "Russian", "kk": "Kazakh"}
COACH_MAX_WORDS = 120

RECOGNIZE_PROMPT = """You are a nutrition assistant. Look at the photo.
Step 1: decide if the photo shows food or a drink that a person would eat or drink.
If it does NOT (a person, an animal, a room, an empty plate, packaging only, text, ...):
answer is_food=false and set every other field to null.
Step 2 (only if it is food): name the main dish with a short common name in the SINGULAR
(1-3 words, e.g. "plov", "caesar salad", "banana", not "bananas"):
name = English, name_ru = Russian, name_kk = Kazakh (Cyrillic). Start each name with a capital letter.
Give its typical nutrition values PER 100 g:
calories_100g (kcal), protein_100g, fat_100g, carbs_100g (grams).
Answer only with JSON."""

# JSON schema Gemini must follow for the photo answer
RECOGNIZE_SCHEMA = {
    "type": "object",
    "properties": {
        "is_food": {"type": "boolean"},
        "name": {"type": ["string", "null"]},
        "name_ru": {"type": ["string", "null"]},
        "name_kk": {"type": ["string", "null"]},
        "calories_100g": {"type": ["number", "null"]},
        "protein_100g": {"type": ["number", "null"]},
        "fat_100g": {"type": ["number", "null"]},
        "carbs_100g": {"type": ["number", "null"]},
    },
    "required": ["is_food", "name", "name_ru", "name_kk", "calories_100g", "protein_100g", "fat_100g", "carbs_100g"],
}


LABEL_PROMPT = """You read nutrition labels on food packages. Look at the photo.
If it does NOT show a nutrition facts table (or it is unreadable): answer is_label=false and set every other field to null.
Otherwise read the values of the table:
- kcal = energy in kcal (if only kJ is printed, divide kJ by 4.184), protein, fat, carbs = grams.
- Use the column "per 100 g" or "per 100 ml" and set per to "100g" or "100ml".
- If the table only shows values per portion and the portion weight is printed, convert them to per 100 g (or 100 ml).
- name = the product name if it is visible on the photo (short, as printed), otherwise null.
Copy the numbers exactly as printed; do not guess values that are not on the label (use null).
Answer only with JSON."""

# JSON schema Gemini must follow for the label answer
LABEL_SCHEMA = {
    "type": "object",
    "properties": {
        "is_label": {"type": "boolean"},
        "name": {"type": ["string", "null"]},
        "kcal": {"type": ["number", "null"]},
        "protein": {"type": ["number", "null"]},
        "fat": {"type": ["number", "null"]},
        "carbs": {"type": ["number", "null"]},
        "per": {"type": ["string", "null"]},
    },
    "required": ["is_label", "name", "kcal", "protein", "fat", "carbs", "per"],
}

def dish_name(dish, lang):
    return getattr(dish, f"name_{lang}", "") or dish.name_en


def user_language(user) -> str:
    return user.preferred_language if user.preferred_language in LANGUAGE_NAMES else "en"


def today_summary(user) -> dict:
    """Today's meals, totals and goal of a user. Used by the Gemini prompt and the basic coach."""
    now = timezone.localtime()  # Asia/Almaty
    meals = list(
        Meal.objects.filter(user=user, eaten_at__date=now.date()).select_related("dish").order_by("eaten_at")
    )
    goal, _ = NutritionGoal.objects.get_or_create(user=user)
    totals = {k: round(sum(getattr(m, k) for m in meals)) for k in ("calories", "protein", "fat", "carbs")}
    return {"now": now, "meals": meals, "totals": totals, "goal": goal}


def coach_system_prompt(user) -> str:
    """System prompt for the AI coach: who the user is and what they ate today."""
    lang = user_language(user)
    day = today_summary(user)
    now, today, goal, totals = day["now"], day["now"].date(), day["goal"], day["totals"]

    meal_lines = [
        f"- {m.meal_type}: {dish_name(m.dish, lang)}, {m.portion_grams} g, {round(m.calories)} kcal"
        for m in day["meals"]
    ] or ["- nothing logged yet"]

    # TODO(health profile): when HealthProfile exists, add the user's food restrictions and
    # conditions here and tell the coach never to suggest food that breaks the restrictions.
    return f"""You are NutriScan's friendly AI nutrition coach.
Rules:
- Answer in {LANGUAGE_NAMES[lang]} only.
- At most {COACH_MAX_WORDS} words. Plain text, no markdown tables.
- Be friendly, practical and specific to the data below.
- Never give medical diagnoses or medication advice. For medical questions, suggest seeing a doctor
  or the user's nutritionist.

Local time now: {now:%H:%M} (use it for greetings and for "today" / "tonight").
User's goal: {goal.get_goal_type_display()}, {goal.daily_calories} kcal per day,
protein {goal.daily_protein} g, fat {goal.daily_fat} g, carbs {goal.daily_carbs} g.
Eaten today ({today.isoformat()}): {totals['calories']} kcal, protein {totals['protein']} g,
fat {totals['fat']} g, carbs {totals['carbs']} g.
Today's meals:
""" + "\n".join(meal_lines)
