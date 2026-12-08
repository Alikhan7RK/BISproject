"""
Barcode scanning for packaged food (JWT required, like the whole API):
    GET  /api/barcode/<code>/      -> the product: 1) our own Dish with this barcode, 2) Open Food Facts
    POST /api/barcode/<code>/add/  -> a Dish from the Open Food Facts product (created once, then reused)
    POST /api/barcode/add/         -> a Dish the USER typed in (unknown product: label read by hand / by AI)

Open Food Facts (OFF) is a free, open product database (https://world.openfoodfacts.org).
Answers of the lookup:
    200 {"found": true, "source": "db" | "off", ...product}
    404 {"found": false, "code": "<code>"}                  OFF does not know it
    503 {"found": false, "error": "lookup_unavailable"}     OFF not reachable (or any other problem)
    400 {"found": false, "error": "invalid_code"}           not 8-14 digits
It never answers 500: an unexpected problem is logged and reported as 503.
"""

import json
import logging
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from django.db import IntegrityError, transaction
from rest_framework import serializers, status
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
OFF_TIMEOUT_S = 5
# OFF asks every app to send its own User-Agent: name/version (contact)
USER_AGENT = "NutriScan/1.0 (student project)"
CACHE_SECONDS = 24 * 60 * 60  # product data hardly ever changes
CACHE_MAX_ITEMS = 500  # in-memory cache, cleared when it gets this big (and on restart)
MIN_CODE_LEN, MAX_CODE_LEN = 8, 14  # EAN-8 / UPC-E, UPC-A (12), EAN-13, GTIN-14
KJ_PER_KCAL = 4.184
DEFAULT_PORTION_G = 100  # when OFF has no serving size
MAX_PORTION_G = 2000  # same limit as a planned portion
MAX_NAME_CHARS = 150  # = Dish.name_en max_length
# Category for packaged products (found by name_en, created if missing)
PACKAGED_CATEGORY = {"name_en": "Packaged products", "name_ru": "Упакованные продукты", "name_kk": "Қапталған өнімдер"}

# code -> (time saved, product dict or None for "not found"). Network errors are NOT cached.
_cache = {}
_cache_lock = threading.Lock()  # runserver handles requests in several threads


class ProductNotFound(Exception):
    pass


class OffUnavailable(Exception):
    pass


# ---------- Barcode numbers ----------


def valid_code(code):
    """Looks like a barcode: 8-14 digits (the check digit is not checked here)."""
    return code.isdigit() and MIN_CODE_LEN <= len(code) <= MAX_CODE_LEN


def _mod10_ok(code):
    """GS1 check digit (EAN-8, UPC-A, EAN-13, GTIN-14): weights 3,1,3,1... from the right, without the check digit."""
    body, check = code[:-1], int(code[-1])
    total = sum(int(d) * (3 if i % 2 == 0 else 1) for i, d in enumerate(reversed(body)))
    return (10 - total % 10) % 10 == check


def upce_to_upca(code):
    """8-digit UPC-E -> 12-digit UPC-A (the short code on small packages), or None if it is not UPC-E."""
    if len(code) != 8 or code[0] not in "01" or not code.isdigit():
        return None
    ns, d, check = code[0], code[1:7], code[7]
    last = d[5]
    if last in "012":
        body = d[0:2] + last + "0000" + d[2:5]
    elif last == "3":
        body = d[0:3] + "00000" + d[3:5]
    elif last == "4":
        body = d[0:4] + "00000" + d[4]
    else:
        body = d[0:5] + "0000" + last
    return ns + body + check


def validate_gtin(code):
    """True if the code is a barcode with a correct check digit (EAN-13, EAN-8, UPC-A, UPC-E, GTIN-14)."""
    if not code.isdigit() or len(code) not in (8, 12, 13, 14):
        return False
    if _mod10_ok(code):
        return True
    upca = upce_to_upca(code)  # an 8-digit code may also be UPC-E (its check digit is UPC-A's)
    return bool(upca and _mod10_ok(upca))


def code_variants(code):
    """The same product can be stored as UPC-A (12 digits) or as EAN-13 with a leading 0."""
    variants = [code]
    if len(code) == 12:
        variants.append(code.zfill(13))
    elif len(code) == 13 and code.startswith("0"):
        variants.append(code[1:])
    return variants


# ---------- Open Food Facts ----------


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
        "brand": brand[:MAX_NAME_CHARS],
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
    if not isinstance(data, dict):
        raise OffUnavailable("Open Food Facts sent something that is not a product")
    return data if data.get("status") == 1 and data.get("product") else None


def _lookup_one(code):
    """One code, cached in memory. Returns the product dict or None (not found)."""
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(code)
    if hit and now - hit[0] < CACHE_SECONDS:
        return hit[1]
    data = _download(code)  # OffUnavailable goes up: not cached, the next try asks OFF again
    product = parse_product(code, data) if data else None
    with _cache_lock:
        if len(_cache) >= CACHE_MAX_ITEMS:
            _cache.clear()
        _cache[code] = (now, product)
    return product


def lookup(code):
    """The OFF product for this barcode (tries the 12/13-digit variants). Raises ProductNotFound / OffUnavailable."""
    for variant in code_variants(code):
        product = _lookup_one(variant)
        if product:
            return {**product, "code": code}  # always answer with the code the user scanned
    raise ProductNotFound(code)


def clear_cache():
    with _cache_lock:
        _cache.clear()


# ---------- Our own database ----------


def find_dish(code):
    """Our Dish for this barcode (also stored as the other 12/13-digit variant), or None."""
    return Dish.objects.filter(barcode__in=code_variants(code)).select_related("category").first()


def packaged_category():
    category, _ = DishCategory.objects.get_or_create(
        name_en=PACKAGED_CATEGORY["name_en"],
        defaults={"name_ru": PACKAGED_CATEGORY["name_ru"], "name_kk": PACKAGED_CATEGORY["name_kk"]},
    )
    return category


def _product_from_dish(dish, code):
    return {
        "code": code, "name": dish.name_en, "name_ru": dish.name_ru, "name_kk": dish.name_kk,
        "brand": "", "image_url": dish.image.url if dish.image else None,
        "calories_100g": float(dish.calories), "protein_100g": float(dish.protein),
        "fat_100g": float(dish.fat), "carbs_100g": float(dish.carbs), "serving_g": dish.default_portion_grams,
    }


def _create_dish(code, ctx, **fields):
    """Creates the Dish with this barcode. Two clicks at the same moment: the second one gets the first dish."""
    try:
        with transaction.atomic():  # a failed INSERT must not break the rest of the request
            dish = Dish.objects.create(category=packaged_category(), barcode=code, ml_label=None, **fields)
    except IntegrityError:
        return Response(DishSerializer(find_dish(code), context=ctx).data)
    return Response(DishSerializer(dish, context=ctx).data, status=status.HTTP_201_CREATED)


# ---------- Views ----------


def _invalid_code():
    return Response({"found": False, "error": "invalid_code"}, status=status.HTTP_400_BAD_REQUEST)


def _unavailable():
    return Response({"found": False, "error": "lookup_unavailable"}, status=status.HTTP_503_SERVICE_UNAVAILABLE)


class BarcodeLookupView(APIView):
    def get(self, request, code):
        if not valid_code(code):
            return _invalid_code()
        ctx = {"request": request}
        try:
            # a) our own database first: a product someone already added (works without internet)
            dish = find_dish(code)
            if dish:
                matched = DishSerializer(dish, context=ctx).data
                return Response({"found": True, "source": "db", **_product_from_dish(dish, code), "matched_dish": matched})
            # b) Open Food Facts
            product = lookup(code)
        except ProductNotFound:
            # c) nobody knows it: the app offers "Add this product" / "Read the label with AI"
            return Response({"found": False, "code": code}, status=status.HTTP_404_NOT_FOUND)
        except OffUnavailable as exc:
            logger.warning("Open Food Facts lookup failed for %s: %s", code, exc)
            return _unavailable()
        except Exception:  # never a 500 for a barcode: log it, tell the user calmly
            logger.exception("Barcode lookup crashed for %s", code)
            return _unavailable()
        return Response({"found": True, "source": "off", **product, "matched_dish": None})


class BarcodeAddView(APIView):
    """
    Creates the Dish for an Open Food Facts product, with OFF's values (read again on the server,
    never taken from the client). 201 = created, 200 = a dish with this barcode already existed.
    """

    def post(self, request, code):
        if not valid_code(code):
            return _invalid_code()
        ctx = {"request": request}
        existing = find_dish(code)
        if existing:
            return Response(DishSerializer(existing, context=ctx).data)
        try:
            product = lookup(code)
        except ProductNotFound:
            return Response({"found": False, "code": code}, status=status.HTTP_404_NOT_FOUND)
        except Exception as exc:
            logger.warning("Open Food Facts lookup failed for %s: %s", code, exc)
            return _unavailable()
        if product["calories_100g"] is None:
            return Response(
                {"detail": "Open Food Facts has no calories for this product.", "error": "no_calories"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return _create_dish(
            code, ctx,
            name_en=product["name"], name_ru=product["name_ru"], name_kk=product["name_kk"],
            calories=product["calories_100g"], protein=product["protein_100g"] or 0,
            fat=product["fat_100g"] or 0, carbs=product["carbs_100g"] or 0,
            default_portion_grams=product["serving_g"] or DEFAULT_PORTION_G,
        )


class ManualProductInput(serializers.Serializer):
    """Body of POST /api/barcode/add/: a product the user typed in from the label (values per 100 g)."""

    code = serializers.CharField(max_length=MAX_CODE_LEN)
    name = serializers.CharField(max_length=MAX_NAME_CHARS)
    calories_100g = serializers.FloatField(min_value=0, max_value=900)
    protein_100g = serializers.FloatField(min_value=0, max_value=100, required=False, default=0)
    fat_100g = serializers.FloatField(min_value=0, max_value=100, required=False, default=0)
    carbs_100g = serializers.FloatField(min_value=0, max_value=100, required=False, default=0)
    default_portion_grams = serializers.IntegerField(min_value=1, max_value=MAX_PORTION_G, required=False, default=DEFAULT_PORTION_G)

    def validate_code(self, value):
        value = value.strip()
        if not validate_gtin(value):
            raise serializers.ValidationError("Not a valid barcode (wrong length or check digit).")
        return value

    def validate_name(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("Enter the product name.")
        return value

    def validate(self, data):
        # 100 g of food cannot hold more than 100 g of protein + fat + carbs (a typo guard)
        if data["protein_100g"] + data["fat_100g"] + data["carbs_100g"] > 100:
            raise serializers.ValidationError({"detail": "Protein + fat + carbs cannot be more than 100 g per 100 g."})
        return data


class ManualBarcodeAddView(APIView):
    """
    POST /api/barcode/add/ - an unknown product (not in our DB, not in OFF): the user typed the
    label values (or Gemini read them and the user checked them). The next scan finds it in our DB.
    201 = created, 200 = a dish with this barcode already existed (it is NOT overwritten).
    """

    def post(self, request):
        data = ManualProductInput(data=request.data)
        data.is_valid(raise_exception=True)
        v = data.validated_data
        ctx = {"request": request}
        existing = find_dish(v["code"])
        if existing:
            return Response(DishSerializer(existing, context=ctx).data)
        return _create_dish(
            v["code"], ctx,
            name_en=v["name"], calories=round(v["calories_100g"], 1), protein=round(v["protein_100g"], 1),
            fat=round(v["fat_100g"], 1), carbs=round(v["carbs_100g"], 1),
            default_portion_grams=v["default_portion_grams"],
        )
