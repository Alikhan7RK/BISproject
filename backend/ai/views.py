"""
Gemini endpoints (JWT required, like the whole API):
    POST /api/ai/recognize/  multipart "photo" -> second opinion on a food photo
    POST /api/ai/dishes/     Gemini's answer   -> a new (or existing) Dish in "Other"
    POST /api/ai/coach/      {"message"}       -> {"answer", "source": "gemini" | "basic"}
    POST /api/ai/label/      multipart "photo" -> numbers of a nutrition label (unknown barcode product)
If Gemini is not available: recognize answers 503 {"detail": ...}; the coach answers with
rule-based tips (source "basic"). The app keeps working without Gemini.
"""

import io
import json
import re

from django.conf import settings
from django.core.cache import cache
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from nutrition.models import Dish, DishCategory
from nutrition.serializers import DishSerializer

from . import gemini, prompts
from .basic_coach import basic_answer

MAX_UPLOAD_BYTES = 8 * 1024 * 1024  # same limit as /api/ml/recognize/
# Formats Pillow detects from the file content. .jfif files are JPEG inside.
IMAGE_MIME_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
NUTRIENT_LIMITS = {"calories_100g": 900, "protein_100g": 100, "fat_100g": 100, "carbs_100g": 100}
MAX_MESSAGE_CHARS = 500
# Room for the answer (~120 words, more tokens in RU/KZ) + thinking on models that need "low"
COACH_MAX_TOKENS = 1500
NAME_FIELDS = ("name", "name_ru", "name_kk")  # Gemini's dish name in EN / RU / KZ
MAX_NAME_CHARS = 100
# Category for dishes added from a Gemini answer (found by name_en, created if missing)
OTHER_CATEGORY = {"name_en": "Other", "name_ru": "Другое", "name_kk": "Басқа"}


def _unavailable(exc):
    return Response({"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)


def _read_image(photo):
    """Returns (bytes, mime type) or None if the file is not a jpg/png/webp image."""
    from PIL import Image

    data = photo.read()
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.verify()  # checks the file is a real, readable image
            mime = IMAGE_MIME_TYPES.get(image.format)
    except Exception:
        return None
    return (data, mime) if mime else None


def _number(value, limit):
    """Gemini's number -> rounded and kept in a sane range (or None)."""
    try:
        return round(min(max(float(value), 0), limit), 1)
    except (TypeError, ValueError):
        return None


def match_dish(name):
    """Finds our Dish for Gemini's dish name ("plov", "Beef plov") or None."""
    term = (name or "").strip().lower()
    if len(term) < 2:
        return None
    # 1) the name is part of a dish name in any language (search_index = all names, lowercase)
    found = Dish.objects.filter(search_index__contains=term).select_related("category")
    if found:
        return min(found, key=lambda d: len(d.name_en))  # shortest = closest ("pizza", not "pizza slice")
    # 2) a dish name appears as whole words inside Gemini's name ("beef plov" -> Plov)
    best, best_len = None, 0
    for dish in Dish.objects.select_related("category"):
        for dish_name in (dish.name_en, dish.name_ru, dish.name_kk, dish.ml_label or ""):
            dish_name = dish_name.strip().lower().replace("_", " ")
            if len(dish_name) > best_len and re.search(rf"\b{re.escape(dish_name)}\b", term):
                best, best_len = dish, len(dish_name)
    return best


class AiRecognizeView(APIView):
    """Gemini's second opinion on a meal photo. Nothing is saved here (like /api/ml/recognize/)."""

    parser_classes = [MultiPartParser]

    def post(self, request):
        photo = request.FILES.get("photo")
        if photo is None:
            return Response({"detail": "Send an image in the 'photo' field."}, status=status.HTTP_400_BAD_REQUEST)
        if photo.size > MAX_UPLOAD_BYTES:
            return Response({"detail": "Image is too large (max 8 MB)."}, status=status.HTTP_400_BAD_REQUEST)
        image = _read_image(photo)
        if image is None:
            return Response(
                {"detail": "Use a JPG, PNG, WEBP or JFIF image."}, status=status.HTTP_400_BAD_REQUEST
            )

        from google.genai import types

        data, mime = image
        try:
            text = gemini.generate(
                [types.Part.from_bytes(data=data, mime_type=mime), prompts.RECOGNIZE_PROMPT],
                system="You identify food on photos and estimate nutrition values.",
                max_tokens=300,
                budget_s=settings.GEMINI_RECOGNIZE_BUDGET_S,
                json_schema=prompts.RECOGNIZE_SCHEMA,
            )
            answer = json.loads(text)
            is_food = answer["is_food"] is True
        except gemini.GeminiUnavailable as exc:
            return _unavailable(exc)
        except (ValueError, KeyError, TypeError):  # not JSON / not the agreed fields
            gemini.logger.error("Gemini recognize answer could not be read: %.200s", text)
            return _unavailable("AI answer could not be read. Please try again.")

        result = {"is_food": is_food, **{k: None for k in NAME_FIELDS}, **{k: None for k in NUTRIENT_LIMITS}}
        dish = None
        if is_food:
            for key in NAME_FIELDS:
                result[key] = (answer.get(key) or "").strip()[:MAX_NAME_CHARS] or None
            for key, limit in NUTRIENT_LIMITS.items():
                result[key] = _number(answer.get(key), limit)
            dish = match_dish(result["name"])
        result["matched_dish"] = DishSerializer(dish, context={"request": request}).data if dish else None
        result["source"] = "gemini"
        return Response(result)


class AiLabelView(APIView):
    """
    Reads a nutrition label photo for a product nobody knows yet (barcode not found).
    Nothing is saved: the numbers fill the "Add this product" form, the user checks them and saves.
    200 {name, kcal, protein, fat, carbs, per: "100g" | "100ml"}, 422 not a label, 503 Gemini busy.
    """

    parser_classes = [MultiPartParser]

    def post(self, request):
        photo = request.FILES.get("photo")
        if photo is None:
            return Response({"detail": "Send an image in the 'photo' field."}, status=status.HTTP_400_BAD_REQUEST)
        if photo.size > MAX_UPLOAD_BYTES:
            return Response({"detail": "Image is too large (max 8 MB)."}, status=status.HTTP_400_BAD_REQUEST)
        image = _read_image(photo)
        if image is None:
            return Response({"detail": "Use a JPG, PNG, WEBP or JFIF image."}, status=status.HTTP_400_BAD_REQUEST)

        from google.genai import types

        data, mime = image
        text = ""
        try:
            text = gemini.generate(
                [types.Part.from_bytes(data=data, mime_type=mime), prompts.LABEL_PROMPT],
                system="You read nutrition facts tables on food packages.",
                max_tokens=300,
                budget_s=settings.GEMINI_RECOGNIZE_BUDGET_S,
                json_schema=prompts.LABEL_SCHEMA,
            )
            answer = json.loads(text)
            is_label = answer["is_label"] is True
        except gemini.GeminiUnavailable as exc:
            return Response({"detail": str(exc), "error": "ai_busy"}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except (ValueError, KeyError, TypeError):  # not JSON / not the agreed fields
            gemini.logger.error("Gemini label answer could not be read: %.200s", text)
            return Response({"detail": "AI answer could not be read.", "error": "ai_busy"},
                            status=status.HTTP_503_SERVICE_UNAVAILABLE)

        result = {
            "name": (answer.get("name") or "").strip()[:MAX_NAME_CHARS] or None,
            "kcal": _number(answer.get("kcal"), NUTRIENT_LIMITS["calories_100g"]),
            "protein": _number(answer.get("protein"), 100),
            "fat": _number(answer.get("fat"), 100),
            "carbs": _number(answer.get("carbs"), 100),
            "per": "100ml" if str(answer.get("per") or "").replace(" ", "").lower() == "100ml" else "100g",
            "source": "gemini",
        }
        if not is_label or result["kcal"] is None:
            return Response({"detail": "No nutrition label found in this photo.", "error": "not_a_label"},
                            status=status.HTTP_422_UNPROCESSABLE_ENTITY)
        return Response(result)


class AiDishInput(serializers.Serializer):
    """Body of POST /api/ai/dishes/: the Gemini answer the user wants to save as a dish."""

    name = serializers.CharField(max_length=MAX_NAME_CHARS)
    name_ru = serializers.CharField(max_length=MAX_NAME_CHARS, required=False, allow_blank=True, allow_null=True)
    name_kk = serializers.CharField(max_length=MAX_NAME_CHARS, required=False, allow_blank=True, allow_null=True)
    calories_100g = serializers.FloatField(min_value=0, max_value=NUTRIENT_LIMITS["calories_100g"])
    protein_100g = serializers.FloatField(min_value=0, max_value=100, required=False, default=0)
    fat_100g = serializers.FloatField(min_value=0, max_value=100, required=False, default=0)
    carbs_100g = serializers.FloatField(min_value=0, max_value=100, required=False, default=0)


class AiDishCreateView(APIView):
    """
    POST /api/ai/dishes/ - turns Gemini's answer (a food we don't have, e.g. "Banana") into a Dish
    in the "Other" category, so the normal meal saving works. A dish with the same English name
    is reused instead of creating a duplicate (201 = created, 200 = already existed).
    """

    def post(self, request):
        data = AiDishInput(data=request.data)
        data.is_valid(raise_exception=True)
        v = data.validated_data
        name = v["name"].strip()
        ctx = {"request": request}

        existing = Dish.objects.filter(name_en__iexact=name).select_related("category").first()
        if existing:
            return Response(DishSerializer(existing, context=ctx).data)

        category, _ = DishCategory.objects.get_or_create(
            name_en=OTHER_CATEGORY["name_en"],
            defaults={"name_ru": OTHER_CATEGORY["name_ru"], "name_kk": OTHER_CATEGORY["name_kk"]},
        )
        dish = Dish.objects.create(
            category=category,
            name_en=name,
            name_ru=(v.get("name_ru") or "").strip(),
            name_kk=(v.get("name_kk") or "").strip(),
            ml_label=None,  # our CNN does not know this dish: manual / Gemini only
            calories=round(v["calories_100g"], 1),
            protein=round(v["protein_100g"], 1),
            fat=round(v["fat_100g"], 1),
            carbs=round(v["carbs_100g"], 1),
        )
        return Response(DishSerializer(dish, context=ctx).data, status=status.HTTP_201_CREATED)


class CoachView(APIView):
    """AI coach: answers with today's meals, the goal and the user's language in mind."""

    def post(self, request):
        message = request.data.get("message")
        message = message.strip() if isinstance(message, str) else ""
        if not message:
            return Response({"detail": "Write a question for the coach."}, status=status.HTTP_400_BAD_REQUEST)
        if len(message) > MAX_MESSAGE_CHARS:
            return Response(
                {"detail": f"Question is too long (max {MAX_MESSAGE_CHARS} characters)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Daily limit per user, counted in Django's cache (in memory, resets on restart: OK for us)
        key = f"coach:{request.user.id}:{timezone.localdate().isoformat()}"
        cache.add(key, 0, timeout=24 * 60 * 60)
        if cache.incr(key) > settings.COACH_DAILY_LIMIT:
            return Response(
                {"detail": f"Daily limit of {settings.COACH_DAILY_LIMIT} coach questions reached. Try tomorrow."},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        try:
            answer = gemini.generate(
                message,
                system=prompts.coach_system_prompt(request.user),
                max_tokens=COACH_MAX_TOKENS,
                budget_s=settings.GEMINI_COACH_BUDGET_S,
            )
        except gemini.GeminiUnavailable as exc:
            # No Gemini model could answer in time: a short rule-based tip from our own data instead
            gemini.logger.warning("Coach falls back to basic tips: %s", exc)
            return Response({"answer": basic_answer(request.user, message), "source": "basic"})
        return Response({"answer": answer, "source": "gemini"})
