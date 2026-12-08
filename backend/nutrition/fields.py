"""
Relative media URLs in the API ("/media/dishes/plov.jpg" instead of "http://localhost:8000/media/...").

DRF normally builds an absolute URL from the request. Behind the `ng serve` proxy that request goes to
127.0.0.1:8000, so a phone (Cloudflare tunnel or LAN) got a link to ITS OWN localhost and the image broke.
A relative URL is loaded from whatever origin the page came from, and the proxy forwards /media to Django.
Upload validation is unchanged: only the output (to_representation) differs.
"""
from django.db import models
from rest_framework import serializers


class RelativeFileField(serializers.FileField):
    def to_representation(self, value):
        return value.url if value else None


class RelativeImageField(serializers.ImageField):
    def to_representation(self, value):
        return value.url if value else None


def use_relative_media_urls():
    """Every ModelSerializer (dishes, meals, avatars) maps ImageField/FileField to the fields above."""
    mapping = serializers.ModelSerializer.serializer_field_mapping
    mapping[models.FileField] = RelativeFileField
    mapping[models.ImageField] = RelativeImageField
