"""
Django settings for the NutriScan backend.

Secrets and machine-specific values come from backend/.env (see .env.example).
"""

import os
from datetime import timedelta
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "dev-only-insecure-key-change-me")
DEBUG = os.getenv("DJANGO_DEBUG", "True") == "True"
ALLOWED_HOSTS = os.getenv("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1").split(",")
# Phone demo (docs/PHONE_DEMO.md): the phone only talks to `ng serve`, whose proxy calls Django at
# 127.0.0.1:8000 with changeOrigin, so Host is always 127.0.0.1:8000. Nothing extra to allow here.

INSTALLED_APPS = [
    "jazzmin",  # nicer Django Admin theme, must be before django.contrib.admin
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # third party
    "rest_framework",
    "rest_framework_simplejwt",
    "corsheaders",
    "django_filters",
    # local
    "accounts",
    "nutrition",
    "ml",
    "ai",
    "chat",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.locale.LocaleMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": BASE_DIR / "db.sqlite3",
    }
}

AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
]

# Internationalization (admin panel follows the browser language)
LANGUAGE_CODE = "en"
LANGUAGES = [("en", "English"), ("ru", "Русский"), ("kk", "Қазақша")]
TIME_ZONE = "Asia/Almaty"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "media/"
MEDIA_ROOT = BASE_DIR / "media"

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# REST framework
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ],
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 20,
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(hours=2),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
}

CORS_ALLOWED_ORIGINS = os.getenv(
    "CORS_ALLOWED_ORIGINS", "http://localhost:4200"
).split(",")

# Food recognition model (trained in Colab, see ml/notebooks)
ML_MODEL_DIR = BASE_DIR / "ml" / "weights"

# Google Gemini (backend/ai/): AI coach + second opinion on photos.
# Plain AI Studio key. No key -> the AI endpoints answer 503, everything else still works.
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash")
# Comma-separated, tried in this order when the main model is busy or out of its daily quota
GEMINI_FALLBACK_MODEL = os.getenv(
    "GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite,gemini-3.8-flash,gemini-3.5-flash-lite"
)
GEMINI_MODEL_TIMEOUT_S = 10  # one request to one model
GEMINI_COACH_BUDGET_S = 15  # whole model chain for a coach answer, then basic tips
GEMINI_RECOGNIZE_BUDGET_S = 20  # whole model chain for a photo, then our CNN alone
GEMINI_PLAN_BUDGET_S = 20  # whole model chain for "Plan my day with AI", then the basic plan
COACH_DAILY_LIMIT = 20  # AI coach questions per user per day (protects the API quota)

# Print our own log messages (ai, ml) to the runserver console
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "loggers": {
        "ai": {"handlers": ["console"], "level": "INFO"},
        "ml": {"handlers": ["console"], "level": "INFO"},
    },
}

# Admin panel look (jazzmin). Which menu items a staff user sees depends on their
# group permissions (see nutrition/migrations/0002_admin_groups.py).
JAZZMIN_SETTINGS = {
    "site_title": "NutriScan Admin",
    "site_header": "NutriScan",
    "site_brand": "NutriScan",
    "welcome_sign": "Welcome to NutriScan admin: manage users, dishes, meals and recommendations",
    "copyright": "NutriScan · KBTU 2026",
    "search_model": ["accounts.User", "nutrition.Dish"],
    "topmenu_links": [
        {"name": "Home", "url": "admin:index"},
        {"name": "Open the app", "url": "http://localhost:4200", "new_window": True},
    ],
    # Menu order: users first, then the food data, then Django's groups
    "order_with_respect_to": [
        "accounts", "accounts.user",
        "nutrition", "nutrition.dish", "nutrition.dishcategory", "nutrition.meal",
        "nutrition.recommendation", "nutrition.nutritiongoal",
        "auth",
    ],
    "icons": {
        "accounts.User": "fas fa-user",
        "auth.Group": "fas fa-users-cog",
        "nutrition.Dish": "fas fa-utensils",
        "nutrition.DishCategory": "fas fa-tags",
        "nutrition.Meal": "fas fa-camera",
        "nutrition.Recommendation": "fas fa-comment-medical",
        "nutrition.NutritionGoal": "fas fa-bullseye",
    },
    "default_icon_parents": "fas fa-folder",
    "default_icon_children": "fas fa-circle",
    "related_modal_active": True,
    "custom_css": "admin/nutriscan.css",  # nutrition/static/admin/nutriscan.css: our green
    "show_ui_builder": False,
}

JAZZMIN_UI_TWEAKS = {
    "navbar": "navbar-success navbar-dark",
    "sidebar": "sidebar-dark-success",
    "brand_colour": "navbar-success",
    "accent": "accent-success",
    "sidebar_nav_child_indent": True,
    "button_classes": {
        "primary": "btn-success",
        "secondary": "btn-outline-secondary",
        "info": "btn-outline-info",
        "warning": "btn-warning",
        "danger": "btn-danger",
        "success": "btn-success",
    },
}
