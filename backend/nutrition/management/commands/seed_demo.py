"""
python manage.py seed_demo

Loads the dish catalog (load_dishes -> nutrition/data/dishes.json), then creates
demo users, a goal, a week of meals, a meal plan for today and tomorrow, a recommendation
and a short chat. Safe to run more than once.
"""

from datetime import timedelta

from django.contrib.auth.models import Group
from django.core.management import call_command
from django.core.management.base import BaseCommand
from django.utils import timezone

from accounts.models import User
from chat.models import Message
from nutrition.models import Dish, Meal, MealPlanEntry, NutritionGoal, Recommendation

# Demo user's meals: index 0 = today, 1 = yesterday, ... 6 = six days ago.
# Default portions, demo goal is 1900 kcal: days 4 and 6 are above it (red bars on the chart).
WEEK_PLAN = [
    [("omelette", "breakfast"), ("caesar_salad", "lunch")],                                       # ~706 kcal
    [("pancakes", "breakfast"), ("ramen", "lunch"), ("steak", "dinner")],                         # ~1377
    [("pizza", "lunch"), ("ice_cream", "snack"), ("plov", "dinner")],                             # ~1339
    [("omelette", "breakfast"), ("beshbarmak", "lunch"), ("shashlik", "dinner"),
     ("chocolate_cake", "snack")],                                                                # ~1712
    [("pancakes", "breakfast"), ("pizza", "lunch"), ("doner", "dinner"), ("donuts", "snack"),
     ("cheesecake", "snack")],                                                                    # ~2264
    [("greek_salad", "lunch"), ("lagman", "dinner"), ("steak", "dinner")],                        # ~1297
    [("blini", "breakfast"), ("plov", "lunch"), ("manty", "dinner"), ("baursak", "snack"),
     ("chocolate_cake", "snack")],                                                                # ~2180
]
# Chat demo <-> nutri: (sender, days ago, hour, minute, text). The last one stays unread for demo.
CHAT = [
    ("nutri", 1, 18, 10, "Hi! I looked at your meals this week. Great job logging every day."),
    ("demo", 1, 18, 25, "Thanks! Dinners are the hardest for me. I often get hungry late in the evening."),
    ("nutri", 1, 18, 40, "That's common. Try more protein at lunch, for example shashlik with a salad "
                         "instead of pizza. It keeps you full longer."),
    ("demo", 1, 19, 5, "Okay, I'll try that. Is plov okay for dinner?"),
    ("nutri", 0, 9, 15, "Plov is fine, just keep the portion around 250 g and add a fresh salad. "
                        "Tell me how this week goes!"),
]
# Demo meal plan: index 0 = today, 1 = tomorrow. (ml_label, meal_type, grams).
# Today starts with the two meals demo already ate (WEEK_PLAN[0]): they are shown as logged,
# dinner and snack are left to "Log this meal" live. Both days stay under the 1900 kcal goal.
PLAN_DAYS = [
    [("omelette", "breakfast", 150), ("caesar_salad", "lunch", 250), ("shashlik", "dinner", 200),
     ("achichuk", "dinner", 150), ("kurt", "snack", 50), ("airan_katyk", "snack", 250)],          # ~1539 kcal
    [("blini", "breakfast", 150), ("beshbarmak", "lunch", 300), ("grilled_salmon", "dinner", 200),
     ("greek_salad", "dinner", 150), ("irimshik", "snack", 50), ("airan_katyk", "snack", 250)],   # ~1752
]
MEAL_TIMES = {"breakfast": (8, 30), "lunch": (13, 0), "snack": (16, 30), "dinner": (19, 0)}

USERS = [
    # username, password, role, admin group (None = no /admin/ group)
    ("admin", "admin12345", User.Role.ADMIN, None),  # superuser: sees everything
    ("nutri", "nutri12345", User.Role.NUTRITIONIST, "Nutritionists"),
    ("editor", "editor12345", User.Role.USER, "Content managers"),  # edits the dish catalog
    ("demo", "demo12345", User.Role.USER, None),
]


class Command(BaseCommand):
    help = "Fill the database with demo data"

    def handle(self, *args, **options):
        # Categories and all dishes come from nutrition/data/dishes.json
        call_command("load_dishes", verbosity=0)

        users = {}
        for username, password, role, group_name in USERS:
            user, created = User.objects.get_or_create(username=username, defaults={"role": role})
            if created:
                user.set_password(password)
                if role == User.Role.ADMIN:
                    user.is_superuser = True
                user.save()
            if group_name:
                # Staff = may log in to /admin/; the group decides which models they see.
                # Groups are created by migration nutrition/0002_admin_groups.
                user.is_staff = True
                user.save()
                user.groups.add(Group.objects.get(name=group_name))
            users[username] = user

        demo, nutri = users["demo"], users["nutri"]
        demo.nutritionist = nutri
        demo.save()
        NutritionGoal.objects.get_or_create(user=demo, defaults={"goal_type": "lose", "daily_calories": 1900})

        # Meals for each of the last 7 days, so the weekly chart looks good in the demo.
        # A day is filled only if demo has no meals on it yet -> safe to run more than once,
        # and running it again on a later day fills the new days.
        now = timezone.localtime()
        today = now.date()
        for days_ago, day_meals in enumerate(WEEK_PLAN):
            day = today - timedelta(days=days_ago)
            if Meal.objects.filter(user=demo, eaten_at__date=day).exists():
                continue
            for label, meal_type in day_meals:
                dish = Dish.objects.get(ml_label=label)
                hour, minute = MEAL_TIMES[meal_type]
                eaten_at = now.replace(year=day.year, month=day.month, day=day.day, hour=hour, minute=minute,
                                       second=0, microsecond=0)
                Meal.objects.create(
                    user=demo, dish=dish, meal_type=meal_type,
                    portion_grams=dish.default_portion_grams,
                    eaten_at=min(eaten_at, now),  # today's meals never in the future
                )

        # Meal plan for today and tomorrow, only for days demo has not planned yet
        for days_ahead, entries in enumerate(PLAN_DAYS):
            day = today + timedelta(days=days_ahead)
            if MealPlanEntry.objects.filter(user=demo, date=day).exists():
                continue
            for label, meal_type, grams in entries:
                dish = Dish.objects.get(ml_label=label)
                # Already eaten today (the seeded meals above): link it, so the plan shows a check mark
                eaten = Meal.objects.filter(user=demo, dish=dish, meal_type=meal_type, eaten_at__date=day).first()
                MealPlanEntry.objects.create(
                    user=demo, date=day, meal_type=meal_type, dish=dish, portion_grams=grams, logged_meal=eaten,
                )

        Recommendation.objects.get_or_create(
            nutritionist=nutri, client=demo, title="Less sugar this week",
            defaults={"text": "Try to replace desserts with fruit and add more protein at breakfast."},
        )

        # Chat: only if demo and nutri have never written to each other (safe to run more than once)
        if not Message.objects.filter(sender__in=[demo, nutri], recipient__in=[demo, nutri]).exists():
            today = timezone.localtime(now).replace(second=0, microsecond=0)
            for i, (sender, days_ago, hour, minute, text) in enumerate(CHAT):
                sent_at = min((today - timedelta(days=days_ago)).replace(hour=hour, minute=minute), now)
                is_last = i == len(CHAT) - 1
                Message.objects.create(
                    sender=users[sender], recipient=nutri if sender == "demo" else demo, text=text,
                    created_at=sent_at, read_at=None if is_last else sent_at,
                )

        self.stdout.write(self.style.SUCCESS(
            "Demo data ready. Logins: admin/admin12345, nutri/nutri12345, editor/editor12345, demo/demo12345"
        ))
