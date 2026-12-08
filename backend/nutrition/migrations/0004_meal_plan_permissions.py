"""
Data migration: nutritionists may VIEW meal plan entries in /admin/ (only their own clients',
see MealPlanEntryAdmin.get_queryset). Same idea as 0002_admin_groups.
"""

from django.contrib.auth.management import create_permissions
from django.db import migrations


def add_permission(apps, schema_editor):
    # Permission rows are normally created after all migrations (post_migrate): create them now
    for app_config in apps.get_app_configs():
        app_config.models_module = True
        create_permissions(app_config, verbosity=0)
        app_config.models_module = None

    Group = apps.get_model("auth", "Group")
    Permission = apps.get_model("auth", "Permission")
    group = Group.objects.filter(name="Nutritionists").first()
    if group:
        perm = Permission.objects.get(content_type__app_label="nutrition", codename="view_mealplanentry")
        group.permissions.add(perm)


def remove_permission(apps, schema_editor):
    Group = apps.get_model("auth", "Group")
    Permission = apps.get_model("auth", "Permission")
    group = Group.objects.filter(name="Nutritionists").first()
    perm = Permission.objects.filter(content_type__app_label="nutrition", codename="view_mealplanentry").first()
    if group and perm:
        group.permissions.remove(perm)


class Migration(migrations.Migration):
    dependencies = [("nutrition", "0003_meal_plan")]

    operations = [migrations.RunPython(add_permission, remove_permission)]
