"""Tests for the Gemini endpoints. Gemini is always mocked: no network, no API key needed."""

import io
import json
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
from nutrition.models import Dish, Meal

PLOV_ANSWER = {
    "is_food": True, "name": "Plov", "calories_100g": 180,
    "protein_100g": 6.5, "fat_100g": 8, "carbs_100g": 22,
}
NOT_FOOD_ANSWER = {
    "is_food": False, "name": None, "calories_100g": None,
    "protein_100g": None, "fat_100g": None, "carbs_100g": None,
}


def answer(text):
    """Looks like a google-genai response: only .text is used."""
    return MagicMock(text=text)


def busy():
    return errors.APIError(503, {"error": {"code": 503, "message": "overloaded", "status": "UNAVAILABLE"}})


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
        for key in ("name", "calories_100g", "protein_100g", "fat_100g", "carbs_100g", "matched_dish"):
            self.assertIsNone(res.data[key], key)

    def test_busy_retry_then_fallback(self):
        self.gemini.models.generate_content.side_effect = [busy(), busy(), answer(json.dumps(PLOV_ANSWER))]
        res = self.recognize()
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self.models_called(), ["main-model", "main-model", "lite-model"])

    def test_busy_everywhere_returns_503(self):
        self.gemini.models.generate_content.side_effect = [busy(), busy(), busy()]
        res = self.recognize()
        self.assertEqual(res.status_code, 503)
        self.assertIn("detail", res.data)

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
    def test_no_key_returns_503(self):
        self.assertEqual(self.recognize().status_code, 503)
        self.assertEqual(self.client.post("/api/ai/coach/", {"message": "hi"}, format="json").status_code, 503)
        self.gemini.models.generate_content.assert_not_called()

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
        self.assertEqual(res.data, {"answer": "Кешкі асқа салат жеңіз."})
        call = self.gemini.models.generate_content.call_args.kwargs
        self.assertEqual(call["contents"], "What should I eat for dinner?")
        system = call["config"].system_instruction
        self.assertIn("Kazakh", system)
        self.assertIn(Dish.objects.get(ml_label="manty").name_kk or "Manty", system)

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
