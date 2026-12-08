"""
Basic coach: a short rule-based answer when no Gemini model can answer (quota, overload, no key).
It only uses our own data: today's totals, the goal and the Dish catalog. No AI, no network,
so the demo never shows "not available". The answer is marked "source": "basic".
"""

import re

from nutrition.models import Dish

from .prompts import dish_name, today_summary, user_language

SUGGESTIONS = 2
LOCAL_CATEGORY = "Kazakh & Central Asian"  # name_en of our local dishes (shown first)
SKIP_CATEGORIES = ("Drinks", "Desserts")  # not "a meal" suggestions

# Word starts that mark a question about food (what to eat / protein / balance), EN + RU + KZ.
# Matched at the START of a word ("eat" in "eating", not in "weather"). A question with none of
# them is "about something else". When unsure we simply give the tips without the extra line.
FOOD_WORDS = (
    # en
    "eat", "ate", "food", "meal", "dinner", "lunch", "breakfast", "snack", "protein", "calor",
    "kcal", "diet", "carb", "fat", "balance", "weight", "hungry", "nutri", "health", "dish", "menu",
    "drink", "water", "sugar", "fiber", "vitamin", "goal", "plov", "salad",
    # ru
    "еда", "еду", "еды", "съе", "поесть", "ешь", "ем ", "пита", "ужин", "обед", "завтрак",
    "перекус", "белк", "белок", "калори", "ккал", "диет", "углев", "жир", "баланс", "сбаланс",
    "вес", "голод", "блюд", "рацион", "пить", "вод", "сахар", "витамин", "худе", "похуд", "цел",
    # kk
    "тамақ", "жеу", "жесем", "жейін", "жеген", "жеймін", "кешкі ас", "түскі ас", "таңғы ас",
    "ақуыз", "көмірсу", "салмақ", "тағам", "ішу", "қант", "дәрумен", "арықта", "мәзір",
    "теңгерім", "рацион", "ашпын", "аштық", "мақсат",
)
_FOOD_RE = re.compile(r"\b(?:" + "|".join(re.escape(w) for w in FOOD_WORDS) + ")", re.IGNORECASE)

TEXTS = {
    "en": {
        "off_topic": "Right now I can only give basic nutrition tips.",
        "left": "You have {kcal} kcal and {protein} g protein left for today.",
        "left_protein_done": "You have {kcal} kcal left for today, and your protein goal is reached.",
        "over": "You are {kcal} kcal over today's goal. Keep the rest of the day light and drink water.",
        "options": "Good options: {items}.",
        "light": "If you are hungry: {items}.",
        "item": "{name} ({grams} g, {kcal} kcal, {protein} g protein)",
    },
    "ru": {
        "off_topic": "Сейчас я могу дать только базовые советы по питанию.",
        "left": "На сегодня осталось {kcal} ккал и {protein} г белка.",
        "left_protein_done": "На сегодня осталось {kcal} ккал, цель по белку уже выполнена.",
        "over": "Вы превысили дневную цель на {kcal} ккал. Остаток дня лучше провести легко и пить воду.",
        "options": "Хорошие варианты: {items}.",
        "light": "Если проголодаетесь: {items}.",
        "item": "{name} ({grams} г, {kcal} ккал, {protein} г белка)",
    },
    "kk": {
        "off_topic": "Қазір мен тек тамақтану бойынша негізгі кеңестер бере аламын.",
        "left": "Бүгінге әлі {kcal} ккал және {protein} г ақуыз қалды.",
        "left_protein_done": "Бүгінге әлі {kcal} ккал қалды, ақуыз мақсаты орындалды.",
        "over": "Бүгінгі мақсаттан {kcal} ккал асып кеттіңіз. Күннің қалған бөлігін жеңіл өткізіп, су ішіңіз.",
        "options": "Жақсы нұсқалар: {items}.",
        "light": "Қарныңыз ашса: {items}.",
        "item": "{name} ({grams} г, {kcal} ккал, {protein} г ақуыз)",
    },
}


def _num(value, lang):
    """1070 -> "1,070" (en) or "1 070" (ru, kk), like the frontend shows numbers."""
    text = f"{round(value):,}"
    return text if lang == "en" else text.replace(",", " ")


def _portion(dish):
    """kcal and protein of one default portion."""
    factor = dish.default_portion_grams / 100
    return float(dish.calories) * factor, float(dish.protein) * factor


def suggest_dishes(kcal_left, exclude_ids=()):
    """
    Up to 2 dishes whose default portion fits the kcal left: local dishes first, then the most
    protein PER KCAL (shashlik before a 625 kcal kuyrdak with the same protein).
    Nothing fits (or over the goal) -> the 2 lightest dishes. Returns (dishes, fits).
    """
    dishes = [
        d for d in Dish.objects.select_related("category").exclude(id__in=exclude_ids)
        if d.category.name_en not in SKIP_CATEGORIES
    ]
    fitting = [d for d in dishes if 0 < _portion(d)[0] <= kcal_left]
    if fitting:
        fitting.sort(key=lambda d: (d.category.name_en != LOCAL_CATEGORY, -_portion(d)[1] / _portion(d)[0]))
        return fitting[:SUGGESTIONS], True
    dishes.sort(key=lambda d: _portion(d)[0])
    return dishes[:SUGGESTIONS], False


def is_food_question(message: str) -> bool:
    """Is the question about eating / protein / balance? (word starts, EN + RU + KZ)"""
    return bool(_FOOD_RE.search(message or ""))


def basic_answer(user, message: str = "") -> str:
    """
    The rule-based reply in the user's language, built from today's summary and goal.
    A question clearly about something else gets one short line first ("only basic tips now").
    """
    text = _tips(user)
    if message.strip() and not is_food_question(message):
        text = f"{TEXTS[user_language(user)]['off_topic']} {text}"
    return text


def _tips(user) -> str:
    lang = user_language(user)
    t = TEXTS[lang]
    day = today_summary(user)
    goal, totals = day["goal"], day["totals"]
    kcal_left = goal.daily_calories - totals["calories"]
    protein_left = goal.daily_protein - totals["protein"]

    if kcal_left <= 0:
        first = t["over"].format(kcal=_num(-kcal_left, lang))
    elif protein_left > 0:
        first = t["left"].format(kcal=_num(kcal_left, lang), protein=_num(protein_left, lang))
    else:
        first = t["left_protein_done"].format(kcal=_num(kcal_left, lang))

    eaten_today = {m.dish_id for m in day["meals"]}  # suggest something different
    dishes, fits = suggest_dishes(kcal_left, eaten_today)
    if not dishes:
        return first
    items = ", ".join(
        t["item"].format(
            name=dish_name(d, lang),
            grams=d.default_portion_grams,
            kcal=_num(_portion(d)[0], lang),
            protein=_num(_portion(d)[1], lang),
        )
        for d in dishes
    )
    return f"{first} {(t['options'] if fits else t['light']).format(items=items)}"
