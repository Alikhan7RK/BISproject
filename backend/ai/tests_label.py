"""POST /api/ai/label/: Gemini reads a nutrition label. Gemini is always mocked."""

import json
from unittest.mock import MagicMock, patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

import ai.gemini as gemini_module
from accounts.models import User
from ai.tests import answer, busy, daily_quota_used_up, png

LABEL = {"is_label": True, "name": "Choco bar", "kcal": 540, "protein": 7.2, "fat": 31, "carbs": 56.4, "per": "100g"}


@override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="main-model", GEMINI_FALLBACK_MODEL="lite-model")
class AiLabelTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User.objects.create_user("demo", password="demo12345")

    def setUp(self):
        gemini_module._out_of_quota_until.clear()
        self.client = APIClient()
        self.client.force_authenticate(User.objects.get(username="demo"))
        self.gemini = MagicMock()
        for target, value in [("ai.gemini._client", self.gemini), ("ai.gemini.time.sleep", None)]:
            patcher = patch(target, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def label(self, photo=None):
        return self.client.post("/api/ai/label/", {"photo": photo or png("label.png")}, format="multipart")

    def test_reads_label_values(self):
        self.gemini.models.generate_content.return_value = answer(json.dumps(LABEL))
        res = self.label()
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["name"], "Choco bar")
        self.assertEqual(res.data["kcal"], 540)
        self.assertEqual(res.data["carbs"], 56.4)
        self.assertEqual(res.data["per"], "100g")
        call = self.gemini.models.generate_content.call_args
        self.assertEqual(call.kwargs["model"], "main-model")

    def test_per_100ml_and_values_kept_in_range(self):
        self.gemini.models.generate_content.return_value = answer(json.dumps(
            {**LABEL, "name": None, "per": "100 ml", "kcal": 42, "fat": 250}
        ))
        res = self.label()
        self.assertEqual(res.data["per"], "100ml")
        self.assertIsNone(res.data["name"])
        self.assertEqual(res.data["fat"], 100)

    def test_not_a_label_422(self):
        self.gemini.models.generate_content.return_value = answer(json.dumps(
            {"is_label": False, "name": None, "kcal": None, "protein": None, "fat": None, "carbs": None, "per": None}
        ))
        res = self.label()
        self.assertEqual(res.status_code, 422)
        self.assertEqual(res.data["error"], "not_a_label")

    def test_busy_uses_the_model_chain_then_503(self):
        self.gemini.models.generate_content.side_effect = busy()
        res = self.label()
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.data["error"], "ai_busy")
        models = {c.kwargs["model"] for c in self.gemini.models.generate_content.call_args_list}
        self.assertEqual(models, {"main-model", "lite-model"})

    def test_daily_quota_is_remembered(self):
        self.gemini.models.generate_content.side_effect = daily_quota_used_up()
        self.assertEqual(self.label().status_code, 503)
        calls = self.gemini.models.generate_content.call_count
        self.assertEqual(self.label().status_code, 503)
        self.assertEqual(self.gemini.models.generate_content.call_count, calls)  # skipped, not asked again

    def test_bad_json_503(self):
        self.gemini.models.generate_content.return_value = answer("not json")
        self.assertEqual(self.label().status_code, 503)

    @override_settings(GEMINI_API_KEY="")
    def test_no_key_503(self):
        self.assertEqual(self.label().data["error"], "ai_busy")

    def test_bad_upload_400(self):
        self.assertEqual(self.client.post("/api/ai/label/", {}, format="multipart").status_code, 400)

    def test_login_required(self):
        self.assertEqual(APIClient().post("/api/ai/label/", {}, format="multipart").status_code, 401)
