"""Tests for the Gemini endpoints. Gemini is always mocked: no network, no API key needed."""

import io
import json
from datetime import timedelta
from unittest.mock import MagicMock, patch

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from google.genai import errors
from PIL import Image
from rest_framework.test import APIClient

from accounts.models import User
import ai.gemini as gemini_module
from ai.basic_coach import LOCAL_CATEGORY, TEXTS, is_food_question, suggest_dishes
from nutrition.models import Dish, Meal, NutritionGoal

PLOV_ANSWER = {
    "is_food": True, "name": "Plov", "name_ru": "Плов", "name_kk": "Палау", "calories_100g": 180,
    "protein_100g": 6.5, "fat_100g": 8, "carbs_100g": 22,
}
NOT_FOOD_ANSWER = {
    "is_food": False, "name": None, "name_ru": None, "name_kk": None, "calories_100g": None,
    "protein_100g": None, "fat_100g": None, "carbs_100g": None,
}


def answer(text):
    """Looks like a google-genai response: only .text is used."""
    return MagicMock(text=text)


def busy():
    return errors.APIError(503, {"error": {"code": 503, "message": "overloaded", "status": "UNAVAILABLE"}})


def daily_quota_used_up():
    """The real 429 the free tier sends after 20 requests a day (the coach bug of 8 Dec)."""
    return errors.APIError(429, {"error": {
        "code": 429, "status": "RESOURCE_EXHAUSTED",
        "message": "You exceeded your current quota. Generate content requests per day limit exceeded on Free Tier.",
        "details": [{"@type": "type.googleapis.com/google.rpc.QuotaFailure",
                     "violations": [{"quotaId": "GenerateRequestsPerDayPerProject-FreeTier"}]}],
    }})


def png(name="meal.png"):
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "orange").save(buf, format="PNG")
    return SimpleUploadedFile(name, buf.getvalue(), content_type="image/png")


@override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="main-model", GEMINI_FALLBACK_MODEL="lite-model")
class AiTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", verbosity=0)

    def setUp(self):
        cache.clear()  # coach limit counter
        gemini_module._out_of_quota_until.clear()  # remembered daily quotas
        self.client = APIClient()
        self.client.force_authenticate(User.objects.get(username="demo"))
        # Fake Gemini client + no real 1 s sleep between retries
        self.gemini = MagicMock()
        patcher = patch("ai.gemini._client", return_value=self.gemini)
        patcher.start()
        self.addCleanup(patcher.stop)
        sleep = patch("ai.gemini.time.sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def recognize(self, photo=None):
        return self.client.post("/api/ai/recognize/", {"photo": photo or png()}, format="multipart")

    def models_called(self):
        return [c.kwargs["model"] for c in self.gemini.models.generate_content.call_args_list]

    # --- recognize ---

    def test_recognize_food_matches_dish(self):
        self.gemini.models.generate_content.return_value = answer(json.dumps(PLOV_ANSWER))
        res = self.recognize()
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.data["is_food"])
        self.assertEqual(res.data["name"], "Plov")
        self.assertEqual(res.data["name_ru"], "Плов")
        self.assertEqual(res.data["name_kk"], "Палау")
        self.assertEqual(res.data["calories_100g"], 180)
        self.assertEqual(res.data["matched_dish"]["ml_label"], "plov")
        self.assertEqual(res.data["source"], "gemini")
        self.assertEqual(self.models_called(), ["main-model"])

    def test_recognize_jfif_is_sent_as_jpeg(self):
        buf = io.BytesIO()
        Image.new("RGB", (8, 8), "green").save(buf, format="JPEG")
        photo = SimpleUploadedFile("meal.jfif", buf.getvalue(), content_type="image/jpeg")
        self.gemini.models.generate_content.return_value = answer(json.dumps(PLOV_ANSWER))
        self.assertEqual(self.recognize(photo).status_code, 200)
        image_part = self.gemini.models.generate_content.call_args.kwargs["contents"][0]
        self.assertEqual(image_part.inline_data.mime_type, "image/jpeg")

    def test_recognize_matches_dish_inside_longer_name(self):
        self.gemini.models.generate_content.return_value = answer(json.dumps({**PLOV_ANSWER, "name": "Uzbek beef plov"}))
        self.assertEqual(self.recognize().data["matched_dish"]["ml_label"], "plov")

    def test_recognize_unknown_dish_has_no_match(self):
        self.gemini.models.generate_content.return_value = answer(json.dumps({**PLOV_ANSWER, "name": "Quinoa bowl"}))
        res = self.recognize()
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(res.data["matched_dish"])

    def test_recognize_not_food(self):
        # Even if Gemini puts values in, is_food=false means everything is null
        self.gemini.models.generate_content.return_value = answer(json.dumps({**NOT_FOOD_ANSWER, "name": "cat"}))
        res = self.recognize()
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.data["is_food"])
        for key in ("name", "name_ru", "name_kk", "calories_100g", "protein_100g", "fat_100g", "carbs_100g", "matched_dish"):
            self.assertIsNone(res.data[key], key)

    def test_busy_retry_then_fallback(self):
        self.gemini.models.generate_content.side_effect = [busy(), busy(), answer(json.dumps(PLOV_ANSWER))]
        res = self.recognize()
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.models_called(), ["main-model", "main-model", "lite-model"])

    def test_busy_everywhere_returns_503(self):
        # each model: one try + one retry
        self.gemini.models.generate_content.side_effect = [busy(), busy(), busy(), busy()]
        res = self.recognize()
        self.assertEqual(res.status_code, 503)
        self.assertIn("detail", res.data)
        self.assertEqual(self.models_called(), ["main-model", "main-model", "lite-model", "lite-model"])

    def test_daily_quota_goes_straight_to_fallback(self):
        """Regression (8 Dec): the coach always failed after the free tier's 20 requests a day.
        The used-up model was retried, then a short 503 of the fallback ended everything."""
        self.gemini.models.generate_content.side_effect = [daily_quota_used_up(), busy(), answer("Eat soup.")]
        res = self.client.post("/api/ai/coach/", {"message": "Dinner?"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["answer"], "Eat soup.")
        # no retry of the used-up model; the fallback gets its retry after a 503
        self.assertEqual(self.models_called(), ["main-model", "lite-model", "lite-model"])

    @override_settings(GEMINI_FALLBACK_MODEL=" lite-model , big-model,main-model,, lite-model")
    def test_fallback_list_tried_in_order(self):
        """Comma-separated fallbacks: spaces, empty items and repeats are ignored."""
        from ai.gemini import model_chain

        self.assertEqual(model_chain(), ["main-model", "lite-model", "big-model"])
        # main: daily quota -> skipped; lite: 503 twice (one retry) -> next; big: answers
        self.gemini.models.generate_content.side_effect = [
            daily_quota_used_up(), busy(), busy(), answer("Eat soup."),
        ]
        res = self.client.post("/api/ai/coach/", {"message": "Dinner?"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.models_called(), ["main-model", "lite-model", "lite-model", "big-model"])

    @override_settings(GEMINI_FALLBACK_MODEL="lite-model,big-model")
    def test_fallback_list_all_out_of_quota(self):
        self.gemini.models.generate_content.side_effect = [daily_quota_used_up()] * 3
        res = self.recognize()
        self.assertEqual(res.status_code, 503)
        self.assertIn("daily limit", res.data["detail"])
        self.assertEqual(self.models_called(), ["main-model", "lite-model", "big-model"])

    def test_daily_quota_everywhere_says_so(self):
        self.gemini.models.generate_content.side_effect = [daily_quota_used_up(), daily_quota_used_up()]
        res = self.recognize()
        self.assertEqual(res.status_code, 503)
        self.assertIn("daily limit", res.data["detail"])
        self.assertEqual(self.models_called(), ["main-model", "lite-model"])

    @override_settings(GEMINI_FALLBACK_MODEL="lite-model,big-model,last-model")
    def test_real_chain_of_8_dec(self):
        """Regression (8 Dec, 2nd bug): the exact errors of the real call. gemini-3.8-flash said
        'Thinking level MINIMAL is not supported' (400) and that 400 stopped the whole chain."""
        thinking_400 = errors.APIError(400, {"error": {
            "code": 400, "status": "INVALID_ARGUMENT",
            "message": "Thinking level MINIMAL is not supported for this model. Please retry with other thinking level.",
        }})
        self.gemini.models.generate_content.side_effect = [
            daily_quota_used_up(),        # main: quota -> next model
            busy(), busy(),               # lite: 503 + retry -> next model
            thinking_400,                 # big: "minimal" rejected -> same model with "low"
            answer("Grilled fish and salad."),
        ]
        res = self.client.post("/api/ai/coach/", {"message": "Dinner?"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data, {"answer": "Grilled fish and salad.", "source": "gemini"})
        calls = self.gemini.models.generate_content.call_args_list
        self.assertEqual(self.models_called(), ["main-model", "lite-model", "lite-model", "big-model", "big-model"])
        levels = [str(c.kwargs["config"].thinking_config.thinking_level).lower() for c in calls[-2:]]
        self.assertTrue("minimal" in levels[0] and "low" in levels[1], levels)

    @override_settings(GEMINI_FALLBACK_MODEL="lite-model")
    def test_other_model_error_or_empty_answer_tries_next_model(self):
        not_found = errors.APIError(404, {"error": {"code": 404, "status": "NOT_FOUND", "message": "model not found"}})
        self.gemini.models.generate_content.side_effect = [not_found, answer("Eat soup.")]
        self.assertEqual(self.client.post("/api/ai/coach/", {"message": "?"}, format="json").data["source"], "gemini")
        self.gemini.models.generate_content.reset_mock()
        self.gemini.models.generate_content.side_effect = [answer(""), answer("Eat soup.")]
        res = self.client.post("/api/ai/coach/", {"message": "?"}, format="json")
        self.assertEqual(res.data["answer"], "Eat soup.")
        self.assertEqual(self.models_called(), ["main-model", "lite-model"])

    def test_daily_quota_is_remembered_until_pacific_midnight(self):
        coach = lambda: self.client.post("/api/ai/coach/", {"message": "Dinner?"}, format="json")
        self.gemini.models.generate_content.side_effect = [daily_quota_used_up(), answer("A")]
        self.assertEqual(coach().data["answer"], "A")
        self.assertEqual(self.models_called(), ["main-model", "lite-model"])

        # next call: the used-up model is skipped without a request
        self.gemini.models.generate_content.reset_mock()
        self.gemini.models.generate_content.side_effect = [answer("B")]
        self.assertEqual(coach().data["answer"], "B")
        self.assertEqual(self.models_called(), ["lite-model"])

        # after 00:00 Pacific the model is asked again
        until = gemini_module._out_of_quota_until["main-model"]
        self.assertEqual((until.hour, until.minute, str(until.tzinfo)), (0, 0, "America/Los_Angeles"))
        self.gemini.models.generate_content.reset_mock()
        self.gemini.models.generate_content.side_effect = [answer("C")]
        with patch("ai.gemini._pacific_now", return_value=until + timedelta(minutes=1)):
            self.assertEqual(coach().data["answer"], "C")
        self.assertEqual(self.models_called(), ["main-model"])

    @override_settings(GEMINI_COACH_BUDGET_S=15, GEMINI_MODEL_TIMEOUT_S=10, GEMINI_FALLBACK_MODEL="lite-model,big-model")
    def test_time_budget_stops_the_chain_and_gives_basic_tips(self):
        """Every request 'takes' 9 s on a fake clock: after the 2nd one the 15 s budget is spent."""
        clock = {"now": 0.0}

        def slow_busy(**kwargs):
            clock["now"] += 9
            raise busy()

        self.gemini.models.generate_content.side_effect = slow_busy
        with patch("ai.gemini._clock", side_effect=lambda: clock["now"]):
            res = self.client.post("/api/ai/coach/", {"message": "What should I eat?"}, format="json")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["source"], "basic")
        # t=0: main (9 s, busy) -> t=9: retry main with the 6 s left -> t=18: over budget, stop
        self.assertEqual(self.models_called(), ["main-model", "main-model"])
        timeouts = [c.kwargs["config"].http_options.timeout for c in self.gemini.models.generate_content.call_args_list]
        self.assertEqual(timeouts, [10_000, 6_000])  # per model 10 s, then only what is left

    @override_settings(GEMINI_FALLBACK_MODEL="lite-model")
    def test_timeout_tries_next_model(self):
        self.gemini.models.generate_content.side_effect = [TimeoutError("read timeout"), answer("Soup.")]
        res = self.client.post("/api/ai/coach/", {"message": "Dinner?"}, format="json")
        self.assertEqual(res.data, {"answer": "Soup.", "source": "gemini"})

    def test_bad_json_returns_503(self):
        self.gemini.models.generate_content.return_value = answer("I think it is plov")
        self.assertEqual(self.recognize().status_code, 503)

    def test_bad_upload_returns_400(self):
        self.assertEqual(self.client.post("/api/ai/recognize/", {}, format="multipart").status_code, 400)
        text_file = SimpleUploadedFile("notes.jpg", b"not an image", content_type="image/jpeg")
        self.assertEqual(self.recognize(text_file).status_code, 400)
        self.gemini.models.generate_content.assert_not_called()

    def test_login_required(self):
        self.assertEqual(APIClient().post("/api/ai/recognize/", {}).status_code, 401)
        self.assertEqual(APIClient().post("/api/ai/coach/", {"message": "hi"}).status_code, 401)

    @override_settings(GEMINI_API_KEY="")
    def test_no_key(self):
        """recognize: 503 (the frontend uses our CNN alone); coach: basic tips instead of an error."""
        self.assertEqual(self.recognize().status_code, 503)
        res = self.client.post("/api/ai/coach/", {"message": "hi"}, format="json")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["source"], "basic")
        self.gemini.models.generate_content.assert_not_called()

    # --- save a Gemini answer as a dish ---

    BANANA = {"name": "Banana", "name_ru": "Банан", "name_kk": "Банан",
              "calories_100g": 89, "protein_100g": 1.1, "fat_100g": 0.3, "carbs_100g": 22.8}

    def test_ai_dish_created_in_other_category(self):
        res = self.client.post("/api/ai/dishes/", self.BANANA, format="json")
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.data["name_en"], "Banana")
        self.assertEqual(res.data["name_ru"], "Банан")
        self.assertEqual(res.data["category"]["name_en"], "Other")
        self.assertEqual(res.data["category"]["name_kk"], "Басқа")
        self.assertIsNone(res.data["ml_label"])
        self.assertEqual(float(res.data["calories"]), 89)
        # the new dish can be logged like any other and is found by search
        meal = self.client.post(
            "/api/meals/",
            {"dish": res.data["id"], "portion_grams": 120, "meal_type": "snack", "eaten_at": timezone.now().isoformat()},
            format="json",
        )
        self.assertEqual(meal.status_code, 201, meal.content)
        self.assertEqual(self.client.get("/api/dishes/", {"search": "банан"}).data["results"][0]["id"], res.data["id"])

    def test_ai_dish_reused_by_name(self):
        first = self.client.post("/api/ai/dishes/", self.BANANA, format="json")
        again = self.client.post("/api/ai/dishes/", {**self.BANANA, "name": "banana", "calories_100g": 95}, format="json")
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.data["id"], first.data["id"])
        self.assertEqual(Dish.objects.filter(name_en__iexact="banana").count(), 1)

    def test_ai_dish_invalid_values_400(self):
        for bad in ({**self.BANANA, "name": ""}, {**self.BANANA, "calories_100g": -5}, {"name": "Banana"}):
            self.assertEqual(self.client.post("/api/ai/dishes/", bad, format="json").status_code, 400, bad)

    # --- coach ---

    def test_coach_answer_uses_today_and_language(self):
        user = User.objects.get(username="demo")
        user.preferred_language = "kk"
        user.save()
        self.client.force_authenticate(user)  # the request must see the new language
        Meal.objects.create(user=user, dish=Dish.objects.get(ml_label="manty"), eaten_at=timezone.now())
        self.gemini.models.generate_content.return_value = answer("Кешкі асқа салат жеңіз.")

        res = self.client.post("/api/ai/coach/", {"message": "What should I eat for dinner?"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data, {"answer": "Кешкі асқа салат жеңіз.", "source": "gemini"})
        call = self.gemini.models.generate_content.call_args.kwargs
        self.assertEqual(call["contents"], "What should I eat for dinner?")
        system = call["config"].system_instruction
        self.assertIn("Kazakh", system)
        self.assertIn(Dish.objects.get(ml_label="manty").name_kk or "Manty", system)

    # --- basic coach (every Gemini model failed) ---

    def set_today(self, *, kcal, protein, lang="en", meals=()):
        """demo user: a known goal, language and exactly these meals today [(ml_label, grams)]."""
        user = User.objects.get(username="demo")
        user.preferred_language = lang
        user.save()
        self.client.force_authenticate(user)
        Meal.objects.filter(user=user).delete()
        NutritionGoal.objects.filter(user=user).update(daily_calories=kcal, daily_protein=protein)
        for label, grams in meals:
            Meal.objects.create(user=user, dish=Dish.objects.get(ml_label=label), portion_grams=grams,
                                eaten_at=timezone.now())
        self.gemini.models.generate_content.side_effect = [busy()] * 10  # every model stays busy

    def ask_basic(self):
        res = self.client.post("/api/ai/coach/", {"message": "What should I eat?"}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["source"], "basic")
        return res.data["answer"]

    def test_basic_coach_kcal_and_protein_left_with_local_dishes_first(self):
        self.set_today(kcal=1500, protein=90)
        text = self.ask_basic()
        self.assertTrue(text.startswith("You have 1,500 kcal and 90 g protein left for today."), text)
        self.assertIn("Good options:", text)
        dishes, fits = suggest_dishes(1500)
        self.assertTrue(fits)
        self.assertEqual(len(dishes), 2)
        self.assertEqual(dishes[0].category.name_en, LOCAL_CATEGORY)
        self.assertEqual(dishes[0].ml_label, "shashlik")  # most protein per kcal among local dishes
        for d in dishes:
            self.assertIn(d.name_en, text)
            self.assertLessEqual(float(d.calories) * d.default_portion_grams / 100, 1500)

    def test_basic_coach_over_goal_in_kazakh(self):
        self.set_today(kcal=300, protein=50, lang="kk", meals=[("manty", 250)])  # 575 kcal
        text = self.ask_basic()
        self.assertIn("275 ккал асып кеттіңіз", text)
        self.assertIn("Қарныңыз ашса:", text)
        self.assertNotIn(Dish.objects.get(ml_label="manty").name_kk, text)  # not what was eaten today

    def test_basic_coach_russian_numbers(self):
        self.set_today(kcal=2400, protein=120, lang="ru", meals=[("pizza", 100)])  # 266 kcal
        text = self.ask_basic()
        self.assertTrue(text.startswith("На сегодня осталось 2 134 ккал"), text)

    def test_food_question_detection(self):
        quick_questions = [  # the chips on the dashboard, en / ru / kk
            "What should I eat for dinner?", "How much protein do I still need today?", "Is my day balanced?",
            "Что съесть на ужин?", "Сколько белка мне ещё нужно сегодня?", "Сбалансирован ли мой день?",
            "Кешкі асқа не жеген дұрыс?", "Бүгін маған тағы қанша ақуыз керек?", "Бүгінгі рационым теңгерімді ме?",
        ]
        for q in quick_questions:
            self.assertTrue(is_food_question(q), q)
        for q in ("What's the weather tomorrow?", "Кто выиграл матч вчера?", "Ертең ауа райы қандай болады?",
                  "Tell me a joke"):
            self.assertFalse(is_food_question(q), q)

    def test_basic_coach_off_topic_line_first(self):
        self.set_today(kcal=1500, protein=90, lang="ru")
        res = self.client.post("/api/ai/coach/", {"message": "Какая завтра погода?"}, format="json")
        self.assertTrue(res.data["answer"].startswith(TEXTS["ru"]["off_topic"] + " На сегодня осталось"), res.data)
        # a food question: no extra line
        res = self.client.post("/api/ai/coach/", {"message": "Что съесть на ужин?"}, format="json")
        self.assertTrue(res.data["answer"].startswith("На сегодня осталось"), res.data)

    def test_coach_empty_message_returns_400(self):
        self.assertEqual(self.client.post("/api/ai/coach/", {"message": "  "}, format="json").status_code, 400)

    @override_settings(COACH_DAILY_LIMIT=20)
    def test_coach_daily_limit(self):
        self.gemini.models.generate_content.return_value = answer("Eat more vegetables.")
        for _ in range(20):
            self.assertEqual(self.client.post("/api/ai/coach/", {"message": "hi"}, format="json").status_code, 200)
        res = self.client.post("/api/ai/coach/", {"message": "hi"}, format="json")
        self.assertEqual(res.status_code, 429)
        self.assertEqual(self.gemini.models.generate_content.call_count, 20)
