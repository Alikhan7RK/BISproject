"""Tests for /api/barcode/. Open Food Facts is always mocked: no network needed."""

import io
import json
import urllib.error
from unittest.mock import MagicMock, patch

from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from nutrition import barcode
from nutrition.models import Dish, DishCategory

NUTELLA = "3017620422003"
OFF_NUTELLA = {
    "code": NUTELLA,
    "status": 1,
    "product": {
        "product_name": "Nutella",
        "product_name_ru": "Нутелла",
        "brands": "Ferrero, Nutella",
        "image_front_url": "https://images.openfoodfacts.org/nutella.jpg",
        "serving_quantity": "15",
        "nutriments": {
            "energy-kcal_100g": 539, "proteins_100g": 6.3, "fat_100g": 30.9, "carbohydrates_100g": 57.5,
        },
    },
}
URLOPEN = "nutrition.barcode.urllib.request.urlopen"


def off_answer(data):
    """Looks like the object urlopen() returns (used in a `with` block)."""
    response = MagicMock()
    response.__enter__.return_value.read.return_value = json.dumps(data).encode("utf-8")
    return response


def http_error(code):
    return urllib.error.HTTPError("https://off", code, "error", {}, io.BytesIO(b"{}"))


class BarcodeTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User.objects.create_user("demo", password="demo12345")

    def setUp(self):
        barcode.clear_cache()
        self.client = APIClient()
        self.client.force_authenticate(User.objects.get(username="demo"))

    def test_login_required(self):
        self.assertEqual(APIClient().get(f"/api/barcode/{NUTELLA}/").status_code, 401)

    @patch(URLOPEN, return_value=off_answer(OFF_NUTELLA))
    def test_lookup_returns_product(self, urlopen):
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["name"], "Nutella")
        self.assertEqual(res.data["brand"], "Ferrero")
        self.assertEqual(res.data["calories_100g"], 539)
        self.assertEqual(res.data["carbs_100g"], 57.5)
        self.assertEqual(res.data["image_url"], "https://images.openfoodfacts.org/nutella.jpg")
        self.assertIsNone(res.data["matched_dish"])
        # our own User-Agent and the 8 s timeout are sent
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_header("User-agent"), "NutriScan student project")
        self.assertIn(f"/api/v2/product/{NUTELLA}.json", request.full_url)
        self.assertEqual(urlopen.call_args.kwargs["timeout"], 8)

    @patch(URLOPEN, return_value=off_answer(OFF_NUTELLA))
    def test_answer_is_cached(self, urlopen):
        self.client.get(f"/api/barcode/{NUTELLA}/")
        self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(urlopen.call_count, 1)

    @patch(URLOPEN, side_effect=http_error(404))
    def test_unknown_product_404(self, urlopen):
        self.assertEqual(self.client.get("/api/barcode/4600000000000/").status_code, 404)

    @patch(URLOPEN, return_value=off_answer({"status": 0, "status_verbose": "product not found"}))
    def test_status_0_is_404(self, urlopen):
        self.assertEqual(self.client.get("/api/barcode/4600000000000/").status_code, 404)

    @patch(URLOPEN, side_effect=urllib.error.URLError("no internet"))
    def test_network_error_503_and_not_cached(self, urlopen):
        self.assertEqual(self.client.get(f"/api/barcode/{NUTELLA}/").status_code, 503)
        self.assertEqual(self.client.get(f"/api/barcode/{NUTELLA}/").status_code, 503)
        self.assertEqual(urlopen.call_count, 2)  # an error is asked again next time

    @patch(URLOPEN, side_effect=TimeoutError())
    def test_timeout_503(self, urlopen):
        self.assertEqual(self.client.get(f"/api/barcode/{NUTELLA}/").status_code, 503)

    @patch(URLOPEN)
    def test_not_a_barcode_400(self, urlopen):
        for code in ["abc", "123", "123456789012345"]:
            self.assertEqual(self.client.get(f"/api/barcode/{code}/").status_code, 400, code)
        urlopen.assert_not_called()

    @patch(URLOPEN)
    def test_energy_only_in_kj_is_converted(self, urlopen):
        data = json.loads(json.dumps(OFF_NUTELLA))
        data["product"]["nutriments"] = {"energy_100g": 2255}
        urlopen.return_value = off_answer(data)
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.data["calories_100g"], 539.0)
        self.assertIsNone(res.data["protein_100g"])

    @patch(URLOPEN, return_value=off_answer(OFF_NUTELLA))
    def test_add_creates_packaged_dish_then_reuses_it(self, urlopen):
        res = self.client.post(f"/api/barcode/{NUTELLA}/add/")
        self.assertEqual(res.status_code, 201, res.content)
        dish = Dish.objects.get(barcode=NUTELLA)
        self.assertEqual(res.data["id"], dish.id)
        self.assertEqual(dish.name_en, "Nutella")
        self.assertEqual(dish.name_ru, "Нутелла")
        self.assertEqual(float(dish.calories), 539)
        self.assertEqual(dish.default_portion_grams, 15)  # OFF's serving size
        self.assertEqual(dish.category.name_kk, "Қапталған")
        self.assertIsNone(dish.ml_label)

        again = self.client.post(f"/api/barcode/{NUTELLA}/add/")
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.data["id"], dish.id)
        self.assertEqual(Dish.objects.filter(barcode=NUTELLA).count(), 1)
        self.assertEqual(DishCategory.objects.filter(name_en="Packaged").count(), 1)

        # the lookup now points to our dish
        self.assertEqual(self.client.get(f"/api/barcode/{NUTELLA}/").data["matched_dish"]["id"], dish.id)

    @patch(URLOPEN, side_effect=urllib.error.URLError("no internet"))
    def test_known_dish_works_offline(self, urlopen):
        category = DishCategory.objects.create(name_en="Packaged")
        Dish.objects.create(category=category, barcode=NUTELLA, name_en="Nutella", calories=539)
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["name"], "Nutella")
        self.assertIsNotNone(res.data["matched_dish"])

    @patch(URLOPEN)
    def test_add_without_calories_400(self, urlopen):
        data = json.loads(json.dumps(OFF_NUTELLA))
        data["product"]["nutriments"] = {}
        urlopen.return_value = off_answer(data)
        self.assertEqual(self.client.post(f"/api/barcode/{NUTELLA}/add/").status_code, 400)
        self.assertFalse(Dish.objects.filter(barcode=NUTELLA).exists())

    @patch(URLOPEN, side_effect=http_error(404))
    def test_add_unknown_product_404(self, urlopen):
        self.assertEqual(self.client.post("/api/barcode/4600000000000/add/").status_code, 404)

    def test_normal_dishes_keep_empty_barcode(self):
        category = DishCategory.objects.create(name_en="Soups")
        Dish.objects.create(category=category, name_en="A", calories=10)
        Dish.objects.create(category=category, name_en="B", calories=10)  # two NULLs are allowed
        self.assertEqual(Dish.objects.filter(barcode__isnull=True).count(), 2)
