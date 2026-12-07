"""
python manage.py load_dishes [--photos <folder>]

Loads the dish catalog from nutrition/data/dishes.json: one Dish per model class
(ml_label = class name in classes.json) + blini (manual choice only).
Safe to run more than once: update_or_create finds an existing dish by ml_label
and updates it instead of creating a duplicate.
Nutrition values are approximate, per 100 g.

--photos <folder>: copies <folder>/<ml_label>.jpg into media/dishes/ for dishes
that have no image yet (dish_photos.zip from the Colab notebook, not in git).
"""

import json
from pathlib import Path

from django.core.files import File
from django.core.management.base import BaseCommand, CommandError

from nutrition.models import Dish, DishCategory

DATA_FILE = Path(__file__).resolve().parents[2] / "data" / "dishes.json"

# key used in dishes.json -> (name_en, name_ru, name_kk).
# name_en is how an existing category is found, so don't rename it (that would create a duplicate).
CATEGORIES = {
    "breakfast": ("Breakfast", "Завтрак", "Таңғы ас"),
    "soups": ("Soups", "Супы", "Сорпалар"),
    "salads": ("Salads", "Салаты", "Салаттар"),
    "main": ("Main dishes", "Основные блюда", "Негізгі тағамдар"),
    "fast_food": ("Fast food", "Фастфуд", "Фастфуд"),
    "seafood": ("Seafood", "Морепродукты", "Теңіз өнімдері"),
    "desserts": ("Desserts", "Десерты", "Десерттер"),
    "baked": ("Baked goods", "Выпечка", "Нан-тоқаш өнімдері"),
    "drinks": ("Drinks", "Напитки", "Сусындар"),
    "kazakh": ("Kazakh & Central Asian", "Казахская и среднеазиатская кухня", "Қазақ және Орта Азия асханасы"),
}

# Codes from the health profile (FoodRestriction.code): restrictions a dish BREAKS,
# e.g. "vegetarian" on meat, "halal" on pork.
RESTRICTION_CODES = {"gluten", "dairy", "nuts", "eggs", "seafood", "vegetarian", "halal"}


def read_dishes():
    with open(DATA_FILE, encoding="utf-8") as f:
        return json.load(f)


class Command(BaseCommand):
    help = "Create or update the dish catalog from nutrition/data/dishes.json"

    def add_arguments(self, parser):
        parser.add_argument("--photos", help="folder with <ml_label>.jpg photos (from dish_photos.zip)")

    def handle(self, *args, **options):
        photos = Path(options["photos"]) if options["photos"] else None
        if photos and not photos.is_dir():
            raise CommandError(f"Photo folder not found: {photos}")

        cats = {}
        for key, (en, ru, kk) in CATEGORIES.items():
            cats[key], _ = DishCategory.objects.update_or_create(
                name_en=en, defaults={"name_ru": ru, "name_kk": kk}
            )

        # Dish.restrictions (M2M -> FoodRestriction) comes with the health profile.
        # Until that migration exists, the codes only live in dishes.json.
        has_restrictions = hasattr(Dish, "restrictions")
        if has_restrictions:
            from nutrition.models import FoodRestriction

        created_count = updated_count = photo_count = 0
        for item in read_dishes():
            label = item["ml_label"]
            if item["category"] not in cats:
                raise CommandError(f"{label}: unknown category '{item['category']}'")
            unknown = set(item["restrictions"]) - RESTRICTION_CODES
            if unknown:
                raise CommandError(f"{label}: unknown restriction codes {sorted(unknown)}")

            dish, created = Dish.objects.update_or_create(
                ml_label=label,
                defaults=dict(
                    category=cats[item["category"]],
                    name_en=item["name_en"], name_ru=item["name_ru"], name_kk=item["name_kk"],
                    calories=item["calories"], protein=item["protein"], fat=item["fat"],
                    carbs=item["carbs"], default_portion_grams=item["default_portion_grams"],
                ),
            )
            if created:
                created_count += 1
            else:
                updated_count += 1

            if has_restrictions:
                dish.restrictions.set(FoodRestriction.objects.filter(code__in=item["restrictions"]))

            # Never replace a photo that is already there (e.g. uploaded by the admin)
            if photos and not dish.image:
                photo = photos / f"{label}.jpg"
                if photo.is_file():
                    with open(photo, "rb") as f:
                        dish.image.save(f"{label}.jpg", File(f), save=True)  # -> MEDIA_ROOT/dishes/
                    photo_count += 1

        if options["verbosity"] > 0:
            self.stdout.write(self.style.SUCCESS(
                f"Dishes: {created_count} created, {updated_count} updated, {photo_count} photos added"
            ))
