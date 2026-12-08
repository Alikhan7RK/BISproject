"""
Barcode scanning for packaged food (JWT required, like the whole API):
    GET  /api/barcode/<code>/      -> the product from Open Food Facts (OFF) + our Dish if we have it
    POST /api/barcode/<code>/add/  -> a Dish in "Packaged" for this barcode (created once, then reused)

Open Food Facts is a free, open product database (https://world.openfoodfacts.org).
Answers: 400 = not a barcode, 404 = OFF does not know the product, 503 = OFF not reachable.
Nothing is saved by GET; the user confirms first, like the photo recognition.
"""

import json
import logging
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from django.db import IntegrityError, transaction
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Dish, DishCategory
from .serializers import DishSerializer

logger = logging.getLogger(__name__)

OFF_URL = "https://world.openfoodfacts.org/api/v2/product/{code}.json"
# Only the fields we use: a smaller answer is faster
OFF_FIELDS = (
    "product_name,product_name_en,product_name_ru,product_name_kk,brands,"
    "image_front_url,image_url,nutriments,serving_quantity"
)
OFF_TIMEOUT_S = 8
# OFF asks every app to send its own User-Agent
USER_AGENT = "NutriScan student project"
CACHE_SECONDS = 24 * 60 * 60  # product data hardly ever changes
CACHE_MAX_ITEMS = 500  # in-memory cache, cleared when it gets this big (and on restart)
MIN_CODE_LEN, MAX_CODE_LEN = 8, 14  # EAN-8, UPC-A (12), EAN-13, GTIN-14
KJ_PER_KCAL = 4.184
DEFAULT_PORTION_G = 100  # when OFF has no serving size
MAX_PORTION_G = 1000
MAX_NAME_CHARS = 150  # = Dish.name_en max_length
# Category for packaged products (found by name_en, created if missing)
PACKAGED_CATEGORY = {"name_en": "Packaged", "name_ru": "Упакованные", "name_kk": "Қапталған"}

# code -> (time saved, product dict or None for "not found"). Network errors are NOT cached.
_cache = {}
_cache_lock = threading.Lock()  # runserver handles requests in several threads


class ProductNotFound(Exception):
    pass


class OffUnavailable(Exception):
    pass


def valid_code(code):
    return code.isdigit() and MIN_CODE_LEN <= len(code) <= MAX_CODE_LEN


def _number(value, limit):
    """OFF number (sometimes a string, sometimes missing) -> rounded, in 0..limit, or None."""
    try:
        return round(min(max(float(value), 0), limit), 1)
    except (TypeError, ValueError):
        return None


def _calories(nutriments):
    """kcal per 100 g. Some products only have energy in kJ: then we convert it."""
    kcal = _number(nutriments.get("energy-kcal_100g"), 900)
    if kcal is None:
        kj = _number(nutriments.get("energy_100g"), 900 * KJ_PER_KCAL)
        kcal = round(kj / KJ_PER_KCAL, 1) if kj is not None else None
    return kcal


def parse_product(code, data):
    """OFF's answer -> our flat product dict (values per 100 g; None when OFF has no value)."""
    p = data.get("product") or {}
    n = p.get("nutriments") or {}
    brand = (p.get("brands") or "").split(",")[0].strip()  # "Ferrero, Nutella" -> "Ferrero"

    def text(key):
        return (p.get(key) or "").strip()[:MAX_NAME_CHARS]

    name = text("product_name_en") or text("product_name") or brand or code
    serving = _number(p.get("serving_quantity"), MAX_PORTION_G)
    return {
        "code": code,
        "name": name,
        "name_ru": text("product_name_ru"),
        "name_kk": text("product_name_kk"),
        "brand": brand,
        "image_url": p.get("image_front_url") or p.get("image_url") or None,
        "calories_100g": _calories(n),
        "protein_100g": _number(n.get("proteins_100g"), 100),
        "fat_100g": _number(n.get("fat_100g"), 100),
        "carbs_100g": _number(n.get("carbohydrates_100g"), 100),
        "serving_g": round(serving) if serving and serving >= 1 else None,
    }


def _download(code):
    """One request to OFF. Returns the parsed JSON, or None when OFF does not know the code."""
    url = OFF_URL.format(code=code) + "?" + urllib.parse.urlencode({"fields": OFF_FIELDS})
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=OFF_TIMEOUT_S) as response:
            data = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:  # OFF answers 404 for an unknown product
            return None
        raise OffUnavailable(f"Open Food Facts answered {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise OffUnavailable(str(exc)) from exc
    return data if data.get("status") == 1 and data.get("product") else None


def lookup(code):
    """The product for this barcode (cached in memory). Raises ProductNotFound / OffUnavailable."""
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(code)
    if hit and now - hit[0] < CACHE_SECONDS:
        product = hit[1]
    else:
        data = _download(code)  # OffUnavailable goes up: not cached, the next try asks OFF again
        product = parse_product(code, data) if data else None
        with _cache_lock:
            if len(_cache) >= CACHE_MAX_ITEMS:
                _cache.clear()
            _cache[code] = (now, product)
    if product is None:
        raise ProductNotFound(code)
    return product


def clear_cache():
    with _cache_lock:
        _cache.clear()


def _get_product(code):
    """(product, None) or (None, error Response) for both views."""
    if not valid_code(code):
        return None, Response(
            {"detail": f"A barcode has {MIN_CODE_LEN}-{MAX_CODE_LEN} digits."}, status=status.HTTP_400_BAD_REQUEST
        )
    try:
        return lookup(code), None
    except ProductNotFound:
        return None, Response({"detail": "Product not found in Open Food Facts."}, status=status.HTTP_404_NOT_FOUND)
    except OffUnavailable as exc:
        logger.warning("Open Food Facts lookup failed for %s: %s", code, exc)
        return None, Response(
            {"detail": "Open Food Facts is not reachable. Try again or choose the dish manually."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


def _product_from_dish(dish):
    """The card for a product we already added, when OFF cannot be asked (offline demo)."""
    return {
        "code": dish.barcode, "name": dish.name_en, "name_ru": dish.name_ru, "name_kk": dish.name_kk,
        "brand": "", "image_url": None, "calories_100g": float(dish.calories),
        "protein_100g": float(dish.protein), "fat_100g": float(dish.fat), "carbs_100g": float(dish.carbs),
        "serving_g": dish.default_portion_grams,
    }


class BarcodeLookupView(APIView):
    def get(self, request, code):
        dish = Dish.objects.filter(barcode=code).select_related("category").first()
        product, error = _get_product(code)
        if error:
            if dish is None:
                return error
            product = _product_from_dish(dish)  # already in our catalog: works without internet
        matched = DishSerializer(dish, context={"request": request}).data if dish else None
        return Response({**product, "matched_dish": matched})


class BarcodeAddView(APIView):
    """
    Creates the Dish for this barcode with OFF's values (read again on the server, never taken from
    the client). 201 = created, 200 = a dish with this barcode already existed.
    """

    def post(self, request, code):
        ctx = {"request": request}
        existing = Dish.objects.filter(barcode=code).select_related("category").first()
        if existing:
            return Response(DishSerializer(existing, context=ctx).data)

        product, error = _get_product(code)
        if error:
            return error
        if product["calories_100g"] is None:
            return Response(
                {"detail": "Open Food Facts has no calories for this product."}, status=status.HTTP_400_BAD_REQUEST
            )

        category, _ = DishCategory.objects.get_or_create(
            name_en=PACKAGED_CATEGORY["name_en"],
            defaults={"name_ru": PACKAGED_CATEGORY["name_ru"], "name_kk": PACKAGED_CATEGORY["name_kk"]},
        )
        try:
            with transaction.atomic():  # a failed INSERT must not break the rest of the request
                dish = Dish.objects.create(
                    category=category,
                    barcode=code,
                    name_en=product["name"],
                    name_ru=product["name_ru"],
                    name_kk=product["name_kk"],
                    calories=product["calories_100g"],
                    protein=product["protein_100g"] or 0,
                    fat=product["fat_100g"] or 0,
                    carbs=product["carbs_100g"] or 0,
                    default_portion_grams=product["serving_g"] or DEFAULT_PORTION_G,
                )
        except IntegrityError:  # two clicks at the same moment: the other request created it
            dish = Dish.objects.get(barcode=code)
            return Response(DishSerializer(dish, context=ctx).data)
        return Response(DishSerializer(dish, context=ctx).data, status=status.HTTP_201_CREATED)
