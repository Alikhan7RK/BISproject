"""Tests for /api/barcode/. Open Food Facts is always mocked: no network needed."""

import io
import json
import urllib.error
from unittest.mock import MagicMock, patch

from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from nutrition import barcode
from nutrition.models import Dish, DishCategory

NUTELLA = "3017620422003"
UPC_A = "036000291452"  # 12 digits; OFF may know it as 0036000291452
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
MANUAL = {
    "code": "4870204390551", "name": "Шоколад Казахстан", "calories_100g": 540,
    "protein_100g": 7, "fat_100g": 32, "carbs_100g": 55, "default_portion_grams": 25,
}


def off_answer(data):
    """Looks like the object urlopen() returns (used in a `with` block)."""
    response = MagicMock()
    response.__enter__.return_value.read.return_value = json.dumps(data).encode("utf-8")
    return response


def http_error(code):
    return urllib.error.HTTPError("https://off", code, "error", {}, io.BytesIO(b"{}"))


class GtinTests(SimpleTestCase):
    def test_valid_check_digits(self):
        for code in ["3017620422003", "5449000000996", "036000291452", "96385074", "04252614", "10012345678902"]:
            self.assertTrue(barcode.validate_gtin(code), code)

    def test_wrong_check_digit_or_length(self):
        for code in ["3017620422004", "5449000000990", "036000291453", "96385075", "123", "abcdefghijklm", ""]:
            self.assertFalse(barcode.validate_gtin(code), code)

    def test_upce_expands_to_upca(self):
        self.assertEqual(barcode.upce_to_upca("04252614"), "042100005264")
        self.assertIsNone(barcode.upce_to_upca("96385074"))  # starts with 9: EAN-8, not UPC-E

    def test_variants(self):
        self.assertEqual(barcode.code_variants(UPC_A), [UPC_A, "0" + UPC_A])
        self.assertEqual(barcode.code_variants("0" + UPC_A), ["0" + UPC_A, UPC_A])
        self.assertEqual(barcode.code_variants(NUTELLA), [NUTELLA])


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
        self.assertEqual(APIClient().post("/api/barcode/add/", MANUAL, format="json").status_code, 401)

    # --- lookup ---

    @patch(URLOPEN)
    def test_db_hit_first_without_internet_call(self, urlopen):
        dish = Dish.objects.create(
            category=barcode.packaged_category(), barcode=NUTELLA, name_en="Nutella", calories=539,
        )
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["source"], "db")
        self.assertTrue(res.data["found"])
        self.assertEqual(res.data["matched_dish"]["id"], dish.id)
        urlopen.assert_not_called()

    @patch(URLOPEN)
    def test_db_hit_for_the_other_upc_variant(self, urlopen):
        Dish.objects.create(category=barcode.packaged_category(), barcode="0" + UPC_A, name_en="X", calories=1)
        self.assertEqual(self.client.get(f"/api/barcode/{UPC_A}/").data["source"], "db")
        urlopen.assert_not_called()

    @patch(URLOPEN, return_value=off_answer(OFF_NUTELLA))
    def test_off_hit(self, urlopen):
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["source"], "off")
        self.assertTrue(res.data["found"])
        self.assertEqual(res.data["name"], "Nutella")
        self.assertEqual(res.data["brand"], "Ferrero")
        self.assertEqual(res.data["calories_100g"], 539)
        self.assertEqual(res.data["carbs_100g"], 57.5)
        self.assertIsNone(res.data["matched_dish"])
        # our own User-Agent and the 5 s timeout are sent
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_header("User-agent"), "NutriScan/1.0 (student project)")
        self.assertIn(f"/api/v2/product/{NUTELLA}.json", request.full_url)
        self.assertEqual(urlopen.call_args.kwargs["timeout"], 5)

    @patch(URLOPEN)
    def test_upc_a_is_also_tried_zero_padded(self, urlopen):
        urlopen.side_effect = [http_error(404), off_answer(OFF_NUTELLA)]
        res = self.client.get(f"/api/barcode/{UPC_A}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["code"], UPC_A)  # the scanned code, not the padded one
        urls = [c.args[0].full_url for c in urlopen.call_args_list]
        self.assertIn(f"/product/{UPC_A}.json", urls[0])
        self.assertIn(f"/product/0{UPC_A}.json", urls[1])

    @patch(URLOPEN, return_value=off_answer(OFF_NUTELLA))
    def test_answer_is_cached(self, urlopen):
        self.client.get(f"/api/barcode/{NUTELLA}/")
        self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(urlopen.call_count, 1)

    @patch(URLOPEN, side_effect=http_error(404))
    def test_unknown_product_404(self, urlopen):
        res = self.client.get("/api/barcode/4870204390557/")
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.json(), {"found": False, "code": "4870204390557"})

    @patch(URLOPEN, return_value=off_answer({"status": 0, "status_verbose": "product not found"}))
    def test_status_0_is_404(self, urlopen):
        self.assertEqual(self.client.get("/api/barcode/4870204390557/").status_code, 404)

    @patch(URLOPEN, side_effect=urllib.error.URLError("no internet"))
    def test_network_error_503_and_not_cached(self, urlopen):
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.json(), {"found": False, "error": "lookup_unavailable"})
        self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(urlopen.call_count, 2)  # an error is asked again next time

    @patch(URLOPEN, side_effect=TimeoutError())
    def test_timeout_503(self, urlopen):
        self.assertEqual(self.client.get(f"/api/barcode/{NUTELLA}/").status_code, 503)

    @patch(URLOPEN, side_effect=RuntimeError("bug"))
    def test_unexpected_error_is_503_not_500(self, urlopen):
        with self.assertLogs("nutrition.barcode", level="ERROR"):
            self.assertEqual(self.client.get(f"/api/barcode/{NUTELLA}/").status_code, 503)

    @patch(URLOPEN)
    def test_not_a_barcode_400(self, urlopen):
        for code in ["abc", "123", "123456789012345"]:
            res = self.client.get(f"/api/barcode/{code}/")
            self.assertEqual(res.status_code, 400, code)
            self.assertEqual(res.json()["error"], "invalid_code")
        urlopen.assert_not_called()

    @patch(URLOPEN)
    def test_energy_only_in_kj_is_converted(self, urlopen):
        data = json.loads(json.dumps(OFF_NUTELLA))
        data["product"]["nutriments"] = {"energy_100g": 2255}
        urlopen.return_value = off_answer(data)
        res = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(res.data["calories_100g"], 539.0)
        self.assertIsNone(res.data["protein_100g"])

    # --- add from Open Food Facts ---

    @patch(URLOPEN, return_value=off_answer(OFF_NUTELLA))
    def test_add_off_product_then_next_scan_hits_db(self, urlopen):
        res = self.client.post(f"/api/barcode/{NUTELLA}/add/")
        self.assertEqual(res.status_code, 201, res.content)
        dish = Dish.objects.get(barcode=NUTELLA)
        self.assertEqual(res.data["id"], dish.id)
        self.assertEqual(dish.name_en, "Nutella")
        self.assertEqual(dish.name_ru, "Нутелла")
        self.assertEqual(float(dish.calories), 539)
        self.assertEqual(dish.default_portion_grams, 15)  # OFF's serving size
        self.assertEqual(dish.category.name_en, "Packaged products")
        self.assertIsNone(dish.ml_label)

        again = self.client.post(f"/api/barcode/{NUTELLA}/add/")
        self.assertEqual(again.status_code, 200)
        self.assertEqual(Dish.objects.filter(barcode=NUTELLA).count(), 1)
        self.assertEqual(DishCategory.objects.filter(name_en="Packaged products").count(), 1)

        lookup = self.client.get(f"/api/barcode/{NUTELLA}/")
        self.assertEqual(lookup.data["source"], "db")
        self.assertEqual(lookup.data["matched_dish"]["id"], dish.id)

    @patch(URLOPEN)
    def test_add_without_calories_400(self, urlopen):
        data = json.loads(json.dumps(OFF_NUTELLA))
        data["product"]["nutriments"] = {}
        urlopen.return_value = off_answer(data)
        res = self.client.post(f"/api/barcode/{NUTELLA}/add/")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["error"], "no_calories")
        self.assertFalse(Dish.objects.filter(barcode=NUTELLA).exists())

    @patch(URLOPEN, side_effect=http_error(404))
    def test_add_unknown_product_404(self, urlopen):
        self.assertEqual(self.client.post("/api/barcode/4870204390557/add/").status_code, 404)

    # --- add a product the user typed in (barcode/add/) ---

    @patch(URLOPEN)
    def test_manual_add_creates_dish_and_next_scan_hits_db(self, urlopen):
        res = self.client.post("/api/barcode/add/", MANUAL, format="json")
        self.assertEqual(res.status_code, 201, res.content)
        dish = Dish.objects.get(barcode=MANUAL["code"])
        self.assertEqual(res.data["id"], dish.id)
        self.assertEqual(dish.name_en, "Шоколад Казахстан")
        self.assertEqual(float(dish.calories), 540)
        self.assertEqual(float(dish.fat), 32)
        self.assertEqual(dish.default_portion_grams, 25)
        self.assertEqual(dish.category.name_kk, "Қапталған өнімдер")
        self.assertIn("шоколад", dish.search_index)  # findable in the manual search

        lookup = self.client.get(f"/api/barcode/{MANUAL['code']}/")
        self.assertEqual(lookup.data["source"], "db")
        urlopen.assert_not_called()

    def test_manual_add_reuses_existing_dish(self):
        first = self.client.post("/api/barcode/add/", MANUAL, format="json")
        second = self.client.post("/api/barcode/add/", {**MANUAL, "name": "Other", "calories_100g": 1}, format="json")
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.data["id"], first.data["id"])
        self.assertEqual(Dish.objects.get(barcode=MANUAL["code"]).name_en, "Шоколад Казахстан")  # not overwritten

    def test_manual_add_defaults(self):
        res = self.client.post("/api/barcode/add/", {"code": NUTELLA, "name": "Nutella", "calories_100g": 539}, format="json")
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.data["default_portion_grams"], 100)
        self.assertEqual(res.data["protein"], "0.0")

    def test_manual_add_validation(self):
        bad = [
            {**MANUAL, "code": "4870204390552"},  # wrong check digit
            {**MANUAL, "code": "12345"},
            {**MANUAL, "name": "   "},
            {**MANUAL, "calories_100g": 1200},
            {**MANUAL, "protein_100g": -1},
            {**MANUAL, "protein_100g": 50, "fat_100g": 40, "carbs_100g": 30},  # 120 g in 100 g
            {**MANUAL, "default_portion_grams": 0},
            {k: v for k, v in MANUAL.items() if k != "calories_100g"},
        ]
        for body in bad:
            self.assertEqual(self.client.post("/api/barcode/add/", body, format="json").status_code, 400, body)
        self.assertFalse(Dish.objects.filter(barcode__isnull=False).exists())

    def test_normal_dishes_keep_empty_barcode(self):
        category = DishCategory.objects.create(name_en="Soups")
        Dish.objects.create(category=category, name_en="A", calories=10)
        Dish.objects.create(category=category, name_en="B", calories=10)  # two NULLs are allowed
        self.assertEqual(Dish.objects.filter(barcode__isnull=True).count(), 2)
