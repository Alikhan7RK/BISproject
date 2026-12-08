from django.apps import AppConfig


class NutritionConfig(AppConfig):
    name = "nutrition"

    def ready(self):
        from .fields import use_relative_media_urls

        use_relative_media_urls()  # image URLs as /media/..., see fields.py
