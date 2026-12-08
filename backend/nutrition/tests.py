import ast
import json
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

from django.conf import settings
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from nutrition.management.commands.load_dishes import CATEGORIES, RESTRICTION_CODES, read_dishes
from nutrition.models import Dish, DishCategory, Meal, MealPlanEntry


class ApiSmokeTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", verbosity=0)

    def login(self, username, password):
        client = APIClient()
        res = client.post("/api/auth/login/", {"username": username, "password": password}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")
        return client

    def test_register_creates_regular_user(self):
        res = APIClient().post(
            "/api/auth/register/",
            {"username": "new", "password": "strongpass123", "role": "admin"},
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(User.objects.get(username="new").role, User.Role.USER)

    def test_api_requires_login(self):
        self.assertEqual(APIClient().get("/api/meals/").status_code, 401)

    def test_dish_search(self):
        client = self.login("demo", "demo12345")
        for term in ["Пицца", "пиц", "PIZZA"]:
            res = client.get("/api/dishes/", {"search": term})
            self.assertEqual(res.data["results"][0]["ml_label"], "pizza", term)

    def test_create_meal_and_summary(self):
        client = self.login("demo", "demo12345")
        pizza = Dish.objects.get(ml_label="pizza")
        res = client.post(
            "/api/meals/",
            {"dish": pizza.id, "portion_grams": 100, "meal_type": "dinner", "eaten_at": timezone.now().isoformat()},
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.data["calories"], 266.0)
        summary = client.get("/api/meals/summary/").data
        self.assertGreaterEqual(summary["totals"]["calories"], 266.0)

    def test_weekly_calories(self):
        # A fresh user: one meal today, one 3 days ago, nothing else
        user = User.objects.create_user("weekly", password="strongpass123")
        pizza = Dish.objects.get(ml_label="pizza")  # 266 kcal / 100 g
        now = timezone.now()
        Meal.objects.create(user=user, dish=pizza, portion_grams=100, eaten_at=now)
        Meal.objects.create(user=user, dish=pizza, portion_grams=200, eaten_at=now - timedelta(days=3))
        # Another user's meal must not be counted
        Meal.objects.create(user=User.objects.get(username="demo"), dish=pizza, portion_grams=500, eaten_at=now)

        client = self.login("weekly", "strongpass123")
        data = client.get("/api/meals/weekly/", {"days": 7}).data
        self.assertEqual(len(data), 7)
        self.assertEqual(data[-1]["date"], timezone.localdate().isoformat())  # oldest first, today last
        self.assertEqual([d["calories"] for d in data], [0, 0, 0, 532, 0, 0, 266])
        self.assertEqual(data[0]["goal"], 2000)  # default goal
        self.assertEqual(client.get("/api/meals/weekly/", {"days": "abc"}).status_code, 400)

    def test_seed_gives_demo_meals_every_day_of_the_week(self):
        call_command("seed_demo", verbosity=0)  # second run must not duplicate meals
        client = self.login("demo", "demo12345")
        data = client.get("/api/meals/weekly/").data
        self.assertTrue(all(d["calories"] > 0 for d in data), data)
        self.assertTrue(any(d["calories"] > d["goal"] for d in data), "some bars should be above the goal")
        from nutrition.management.commands.seed_demo import WEEK_PLAN

        planned = sum(len(day) for day in WEEK_PLAN)
        self.assertEqual(Meal.objects.filter(user__username="demo").count(), planned)

    def test_nutritionist_sees_only_own_clients(self):
        pizza = Dish.objects.get(ml_label="pizza")
        # A user who is NOT nutri's client (no nutritionist), with a meal today
        stranger = User.objects.create_user("stranger", password="strongpass123")
        Meal.objects.create(user=stranger, dish=pizza, eaten_at=timezone.now())
        # A second nutritionist must not see demo, who is nutri's client
        User.objects.create_user("nutri2", password="strongpass123", role=User.Role.NUTRITIONIST)
        demo = User.objects.get(username="demo")

        nutri = self.login("nutri", "nutri12345")
        self.assertEqual([c["username"] for c in nutri.get("/api/clients/").data["results"]], ["demo"])
        self.assertEqual(nutri.get(f"/api/clients/{stranger.id}/").status_code, 404)
        self.assertEqual(nutri.get(f"/api/clients/{stranger.id}/meals/").status_code, 404)
        payload = {"client": stranger.id, "title": "Hi", "text": "Eat less"}
        self.assertEqual(nutri.post("/api/recommendations/", payload, format="json").status_code, 400)

        # Own client works: profile with today's calories, last 7 days of meals only
        Meal.objects.create(user=demo, dish=pizza, eaten_at=timezone.now() - timedelta(days=10))
        detail = nutri.get(f"/api/clients/{demo.id}/").data
        self.assertGreater(detail["today_calories"], 0)
        self.assertEqual(detail["daily_calories"], 1900)
        meals = nutri.get(f"/api/clients/{demo.id}/meals/", {"days": 7}).data
        week_start = timezone.localdate() - timedelta(days=6)
        self.assertTrue(meals)
        self.assertTrue(all(timezone.localdate(datetime.fromisoformat(m["eaten_at"])) >= week_start for m in meals))

        other = self.login("nutri2", "strongpass123")
        self.assertEqual(other.get("/api/clients/").data["results"], [])
        self.assertEqual(other.get(f"/api/clients/{demo.id}/meals/").status_code, 404)
        # A regular user cannot use the client endpoints at all
        self.assertEqual(self.login("demo", "demo12345").get(f"/api/clients/{demo.id}/meals/").status_code, 403)

    def test_recommendations_filtered_by_client(self):
        demo = User.objects.get(username="demo")
        nutri = self.login("nutri", "nutri12345")
        nutri.post("/api/recommendations/", {"client": demo.id, "title": "A", "text": "B"}, format="json")
        res = nutri.get("/api/recommendations/", {"client": demo.id}).data["results"]
        self.assertTrue(res and all(r["client"] == demo.id for r in res))

    def test_users_only_see_own_meals(self):
        other = User.objects.create_user("other", password="strongpass123")
        Meal.objects.create(user=other, dish=Dish.objects.first(), eaten_at=timezone.now())
        client = self.login("demo", "demo12345")
        ids = [m["id"] for m in client.get("/api/meals/").data["results"]]
        self.assertFalse(Meal.objects.filter(id__in=ids, user=other).exists())

    def test_global_search_returns_three_types(self):
        client = self.login("demo", "demo12345")
        res = client.get("/api/search/", {"q": "nu"})
        self.assertEqual(set(res.data), {"dishes", "meals", "nutritionists"})
        self.assertEqual(res.data["nutritionists"][0]["username"], "nutri")

    def test_only_nutritionist_can_write_recommendation(self):
        demo = User.objects.get(username="demo")
        user_client = self.login("demo", "demo12345")
        payload = {"client": demo.id, "title": "Hi", "text": "Eat more fiber"}
        self.assertEqual(user_client.post("/api/recommendations/", payload, format="json").status_code, 403)
        nutri_client = self.login("nutri", "nutri12345")
        self.assertEqual(nutri_client.post("/api/recommendations/", payload, format="json").status_code, 201)

    def test_recognize_maps_predictions_to_dishes(self):
        """Fake model: checks the endpoint links predicted labels to Dish rows."""
        from unittest import mock

        from django.core.files.uploadedfile import SimpleUploadedFile

        fake = mock.Mock()
        fake.predict.return_value = [
            {"label": "pizza", "confidence": 0.92},
            {"label": "unknown_food", "confidence": 0.05},
        ]
        client = self.login("demo", "demo12345")
        photo = SimpleUploadedFile("x.jpg", b"img", content_type="image/jpeg")
        with mock.patch("ml.views.FoodPredictor.get", return_value=fake):
            res = client.post("/api/ml/recognize/", {"photo": photo}, format="multipart")
        self.assertEqual(res.status_code, 200)
        first, second = res.data["predictions"]
        self.assertEqual(first["dish"]["name_en"], "Pizza")
        self.assertIsNone(second["dish"])

    def test_recognize_without_model_returns_503(self):
        client = self.login("demo", "demo12345")
        from unittest import mock

        from django.core.files.uploadedfile import SimpleUploadedFile

        from ml.predictor import ModelNotReady

        photo = SimpleUploadedFile("x.jpg", b"not-really-an-image", content_type="image/jpeg")
        # Pretend the weights are missing, so the test gives the same result
        # on a machine with a trained model and on one without it.
        with mock.patch("ml.views.FoodPredictor.get", side_effect=ModelNotReady("no weights")):
            res = client.post("/api/ml/recognize/", {"photo": photo}, format="multipart")
        self.assertEqual(res.status_code, 503)

    def test_goal_get_and_patch(self):
        client = self.login("demo", "demo12345")
        self.assertEqual(client.get("/api/goal/").data["daily_calories"], 1900)  # from seed_demo
        res = client.patch(
            "/api/goal/",
            {"daily_calories": 2100, "daily_protein": 130, "daily_fat": 70, "daily_carbs": 240},
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        goal = client.get("/api/goal/").data
        self.assertEqual(
            (goal["daily_calories"], goal["daily_protein"], goal["daily_fat"], goal["daily_carbs"]),
            (2100, 130, 70, 240),
        )
        # the summary (dashboard macros card) sees the new goal right away
        self.assertEqual(client.get("/api/meals/summary/").data["goal"]["daily_protein"], 130)

    def test_goal_patch_rejects_unrealistic_values(self):
        client = self.login("demo", "demo12345")
        bad = [
            {"daily_calories": 0},
            {"daily_calories": 100000},
            {"daily_protein": -5},
            {"daily_protein": 0},
            {"daily_fat": 5000},
            {"daily_carbs": 1001},
            {"daily_carbs": "abc"},
        ]
        for data in bad:
            res = client.patch("/api/goal/", data, format="json")
            self.assertEqual(res.status_code, 400, data)
            self.assertIn(next(iter(data)), res.data)  # the error names the field
        self.assertEqual(client.get("/api/goal/").data["daily_calories"], 1900)  # nothing was saved

    def test_goal_is_per_user(self):
        self.login("demo", "demo12345").patch("/api/goal/", {"daily_protein": 140}, format="json")
        self.assertNotEqual(self.login("nutri", "nutri12345").get("/api/goal/").data["daily_protein"], 140)

    def test_seed_renames_dish_and_updates_search(self):
        # seed_demo renamed "Pancakes" -> "Pancakes (thick)" / "Панкейки"; search must follow the new names
        client = self.login("demo", "demo12345")
        labels = lambda term: {d["ml_label"] for d in client.get("/api/dishes/", {"search": term}).data["results"]}
        Dish.objects.filter(ml_label="pancakes").update(name_ru="Блины", search_index="pancakes блины")
        call_command("seed_demo", verbosity=0)
        self.assertEqual(labels("панкейк"), {"pancakes"})
        self.assertEqual(labels("блины"), {"blini"})
        self.assertEqual(labels("плов"), {"plov"})


class MealPlanTests(TestCase):
    """Weekly meal planner: /api/plan/ (Gemini is tested in ai/tests.py)."""

    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", verbosity=0)
        cls.plov = Dish.objects.get(ml_label="plov")  # 200 kcal / 100 g, usual portion 300 g
        cls.user = User.objects.create_user("planner", password="strongpass123")
        cls.other = User.objects.create_user("other", password="strongpass123")

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.today = timezone.localdate()

    def add(self, day=None, **extra):
        body = {"date": (day or self.today).isoformat(), "meal_type": "lunch", "dish": self.plov.id, **extra}
        return self.client.post("/api/plan/", body, format="json")

    def test_create_uses_default_portion_and_counts_kcal(self):
        res = self.add()
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.data["portion_grams"], 300)
        self.assertEqual(res.data["calories"], 600.0)
        self.assertFalse(res.data["is_logged"])
        self.assertEqual(res.data["dish_detail"]["ml_label"], "plov")

    def test_list_returns_seven_days_from_start(self):
        monday = self.today - timedelta(days=self.today.weekday())
        for offset in (0, 6, 7, -1):  # Monday and Sunday are in the week, the days around it are not
            MealPlanEntry.objects.create(user=self.user, date=monday + timedelta(days=offset), dish=self.plov)
        res = self.client.get("/api/plan/", {"start": monday.isoformat()})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 2)
        self.assertEqual(len(self.client.get("/api/plan/").data), 2)  # default start = this Monday
        self.assertEqual(self.client.get("/api/plan/", {"start": "12/08/2026"}).status_code, 400)

    def test_only_own_entries(self):
        theirs = MealPlanEntry.objects.create(user=self.other, date=self.today, dish=self.plov)
        self.assertEqual(self.client.get("/api/plan/", {"start": self.today.isoformat()}).data, [])
        self.assertEqual(self.client.patch(f"/api/plan/{theirs.id}/", {"portion_grams": 1}, format="json").status_code, 404)
        self.assertEqual(self.client.delete(f"/api/plan/{theirs.id}/").status_code, 404)
        self.assertEqual(self.client.post(f"/api/plan/{theirs.id}/log/").status_code, 404)
        self.assertEqual(APIClient().get("/api/plan/").status_code, 401)

    def test_patch_portion_and_delete(self):
        entry_id = self.add().data["id"]
        res = self.client.patch(f"/api/plan/{entry_id}/", {"portion_grams": 150}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["calories"], 300.0)
        self.assertEqual(self.client.patch(f"/api/plan/{entry_id}/", {"portion_grams": 0}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"/api/plan/{entry_id}/").status_code, 204)
        self.assertFalse(MealPlanEntry.objects.filter(id=entry_id).exists())

    def test_log_creates_linked_meal_once(self):
        entry_id = self.add(portion_grams=250, meal_type="dinner").data["id"]
        res = self.client.post(f"/api/plan/{entry_id}/log/")
        self.assertEqual(res.status_code, 201, res.content)
        self.assertTrue(res.data["is_logged"])
        meal = Meal.objects.get(id=res.data["logged_meal"])
        self.assertEqual((meal.user, meal.dish, meal.portion_grams, meal.meal_type), (self.user, self.plov, 250, "dinner"))
        self.assertEqual(timezone.localdate(meal.eaten_at), self.today)
        # twice -> 400, and a logged entry can't be changed any more
        self.assertEqual(self.client.post(f"/api/plan/{entry_id}/log/").status_code, 400)
        self.assertEqual(self.client.patch(f"/api/plan/{entry_id}/", {"portion_grams": 100}, format="json").status_code, 400)
        self.assertEqual(Meal.objects.filter(user=self.user).count(), 1)
        # deleting the meal from History makes the entry "not logged" again
        meal.delete()
        self.assertFalse(MealPlanEntry.objects.get(id=entry_id).is_logged)

    def test_log_past_and_future_days(self):
        past = self.add(self.today - timedelta(days=2), meal_type="breakfast").data["id"]
        meal = Meal.objects.get(id=self.client.post(f"/api/plan/{past}/log/").data["logged_meal"])
        eaten = timezone.localtime(meal.eaten_at)
        self.assertEqual((eaten.date(), eaten.hour), (self.today - timedelta(days=2), 8))  # usual breakfast time
        future = self.add(self.today + timedelta(days=1)).data["id"]
        self.assertEqual(self.client.post(f"/api/plan/{future}/log/").status_code, 400)

    def test_summary_planned_kcal_per_day(self):
        self.add()  # 600 kcal today
        self.add(meal_type="snack", portion_grams=50)  # +100
        start = self.today - timedelta(days=1)
        res = self.client.get("/api/plan/summary/", {"start": start.isoformat()})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["goal"], 2000)
        days = res.data["days"]
        self.assertEqual(len(days), 7)
        self.assertEqual(days[0]["calories"], 0)
        self.assertEqual((days[1]["date"], days[1]["calories"], days[1]["entries"]), (self.today.isoformat(), 700.0, 2))

    def test_seed_plans_today_and_tomorrow_for_demo(self):
        call_command("seed_demo", verbosity=0)  # second run must not duplicate the plan
        from nutrition.management.commands.seed_demo import PLAN_DAYS

        demo = User.objects.get(username="demo")
        self.assertEqual(MealPlanEntry.objects.filter(user=demo).count(), sum(len(d) for d in PLAN_DAYS))
        today = MealPlanEntry.objects.filter(user=demo, date=self.today)
        self.assertEqual({e.meal_type for e in today if e.is_logged}, {"breakfast", "lunch"})
        self.assertTrue(MealPlanEntry.objects.filter(user=demo, date=self.today + timedelta(days=1)).exists())


# The 101 Food-101 class names in torchvision's order (alphabetical). The v3 notebook only gets
# them at runtime (datasets.Food101(...).classes), so they are written out here.
FOOD101_CLASSES = """
apple_pie baby_back_ribs baklava beef_carpaccio beef_tartare beet_salad beignets bibimbap
bread_pudding breakfast_burrito bruschetta caesar_salad cannoli caprese_salad carrot_cake ceviche
cheese_plate cheesecake chicken_curry chicken_quesadilla chicken_wings chocolate_cake
chocolate_mousse churros clam_chowder club_sandwich crab_cakes creme_brulee croque_madame cup_cakes
deviled_eggs donuts dumplings edamame eggs_benedict escargots falafel filet_mignon fish_and_chips
foie_gras french_fries french_onion_soup french_toast fried_calamari fried_rice frozen_yogurt
garlic_bread gnocchi greek_salad grilled_cheese_sandwich grilled_salmon guacamole gyoza hamburger
hot_and_sour_soup hot_dog huevos_rancheros hummus ice_cream lasagna lobster_bisque
lobster_roll_sandwich macaroni_and_cheese macarons miso_soup mussels nachos omelette onion_rings
oysters pad_thai paella pancakes panna_cotta peking_duck pho pizza pork_chop poutine prime_rib
pulled_pork_sandwich ramen ravioli red_velvet_cake risotto samosa sashimi scallops seaweed_salad
shrimp_and_grits spaghetti_bolognese spaghetti_carbonara spring_rolls steak strawberry_shortcake
sushi tacos takoyaki tiramisu tuna_tartare waffles
""".split()

NOTEBOOK = settings.BASE_DIR / "ml" / "notebooks" / "train_food_model_v3.ipynb"
CURRENT_CLASSES = settings.BASE_DIR / "ml" / "weights" / "classes.json"
MANUAL_ONLY = {"blini"}  # dishes without a model class


def notebook_classes():
    """CLASSES of the v3 notebook: Food-101 names + the keys of CAFD_CLASSES (read from the .ipynb)."""
    notebook = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
    for cell in notebook["cells"]:
        source = "".join(cell["source"])
        if cell["cell_type"] == "code" and "CAFD_CLASSES = {" in source:
            for node in ast.walk(ast.parse(source)):
                if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == "CAFD_CLASSES":
                    return FOOD101_CLASSES + list(ast.literal_eval(node.value))
    raise AssertionError("CAFD_CLASSES not found in the notebook")


class DishCatalogTests(TestCase):
    def test_food101_list_is_complete(self):
        self.assertEqual(len(FOOD101_CLASSES), 101)
        self.assertEqual(FOOD101_CLASSES, sorted(set(FOOD101_CLASSES)))

    def test_every_notebook_class_has_a_dish_entry(self):
        classes = notebook_classes()
        self.assertEqual(len(classes), 133)
        self.assertIn("plov", classes)
        labels = {d["ml_label"] for d in read_dishes()}
        self.assertEqual(set(classes) - labels, set(), "classes without a dish in dishes.json")
        self.assertEqual(labels - set(classes), MANUAL_ONLY, "dishes.json has labels the model doesn't know")
        # the model installed right now must be covered too
        current = json.loads(CURRENT_CLASSES.read_text(encoding="utf-8"))
        self.assertEqual(set(current) - labels, set())

    def test_dishes_json_is_valid(self):
        dishes = read_dishes()
        labels = [d["ml_label"] for d in dishes]
        self.assertEqual(len(labels), len(set(labels)), "duplicate ml_label")
        for d in dishes:
            self.assertIn(d["category"], CATEGORIES, d["ml_label"])
            self.assertLessEqual(set(d["restrictions"]), RESTRICTION_CODES, d["ml_label"])
            self.assertGreater(d["calories"], 0, d["ml_label"])
            self.assertGreater(d["default_portion_grams"], 0, d["ml_label"])
            for field in ["name_en", "name_ru", "name_kk"]:
                self.assertTrue(d[field].strip(), f"{d['ml_label']}: empty {field}")

    def test_load_dishes_twice_no_duplicates(self):
        call_command("load_dishes", verbosity=0)
        call_command("load_dishes", verbosity=0)
        self.assertEqual(Dish.objects.count(), len(read_dishes()))
        self.assertEqual(DishCategory.objects.count(), len(CATEGORIES))
        self.assertEqual(Dish.objects.get(ml_label="kurt").name_kk, "Құрт")

    def test_load_dishes_photos(self):
        with tempfile.TemporaryDirectory() as photos, tempfile.TemporaryDirectory() as media:
            Path(photos, "pizza.jpg").write_bytes(b"fake-jpeg")
            Path(photos, "kurt.jpg").write_bytes(b"fake-jpeg")
            with override_settings(MEDIA_ROOT=media):
                call_command("load_dishes", verbosity=0)
                # an image the admin already set must not be replaced
                Dish.objects.filter(ml_label="kurt").update(image="dishes/my_kurt.jpg")
                call_command("load_dishes", photos=photos, verbosity=0)
                call_command("load_dishes", photos=photos, verbosity=0)  # second run: no new copies
                self.assertEqual(Dish.objects.get(ml_label="pizza").image.name, "dishes/pizza.jpg")
                self.assertEqual(Dish.objects.get(ml_label="kurt").image.name, "dishes/my_kurt.jpg")
                self.assertEqual(sorted(p.name for p in Path(media, "dishes").iterdir()), ["pizza.jpg"])
                self.assertFalse(Dish.objects.get(ml_label="plov").image)


class AdminAccessTests(TestCase):
    """Role-based access in /admin/: groups decide which models, get_queryset decides which rows."""

    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", verbosity=0)

    def admin_client(self, username):
        from django.test import Client
        client = Client()
        client.force_login(User.objects.get(username=username))
        return client

    def test_groups_created_by_migration(self):
        from django.contrib.auth.models import Group
        content = Group.objects.get(name="Content managers")
        nutri = Group.objects.get(name="Nutritionists")
        content_perms = set(content.permissions.values_list("codename", flat=True))
        nutri_perms = set(nutri.permissions.values_list("codename", flat=True))
        self.assertIn("delete_dish", content_perms)
        self.assertIn("add_dishcategory", content_perms)
        self.assertNotIn("view_meal", content_perms)
        self.assertIn("view_meal", nutri_perms)
        self.assertIn("add_recommendation", nutri_perms)
        self.assertNotIn("change_dish", nutri_perms)

    def test_content_manager_sees_only_dishes(self):
        client = self.admin_client("editor")
        self.assertEqual(client.get("/admin/nutrition/dish/").status_code, 200)
        self.assertEqual(client.get("/admin/nutrition/dish/add/").status_code, 200)
        self.assertEqual(client.get("/admin/nutrition/meal/").status_code, 403)
        self.assertEqual(client.get("/admin/accounts/user/").status_code, 403)

    def test_nutritionist_sees_only_own_clients_meals(self):
        stranger = User.objects.create_user("stranger", password="strongpass123")
        Meal.objects.create(user=stranger, dish=Dish.objects.get(ml_label="pizza"), eaten_at=timezone.now())
        client = self.admin_client("nutri")
        res = client.get("/admin/nutrition/meal/")
        self.assertEqual(res.status_code, 200)
        owners = set(res.context["cl"].queryset.values_list("user__username", flat=True))
        self.assertEqual(owners, {"demo"})
        self.assertEqual(client.get("/admin/nutrition/dish/add/").status_code, 403)

    def test_admin_user_list_and_csv_export(self):
        client = self.admin_client("admin")
        self.assertEqual(client.get("/admin/accounts/user/").status_code, 200)
        ids = list(Dish.objects.filter(ml_label__in=["plov", "pizza"]).values_list("id", flat=True))
        res = client.post("/admin/nutrition/dish/", {"action": "export_csv", "_selected_action": ids})
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res["Content-Type"].startswith("text/csv"))
        text = res.content.decode("utf-8-sig")
        self.assertTrue(text.startswith("name_en,name_ru"))
        self.assertEqual(len(text.strip().splitlines()), 3)  # header + 2 dishes
