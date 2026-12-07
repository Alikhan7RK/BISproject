"""
Data migration: two staff groups for the admin panel (role-based access).

A staff user (is_staff=True) sees in /admin/ only the models their group has
permissions for. Superusers (our "admin") see everything.
"""

from django.contrib.auth.management import create_permissions
from django.db import migrations

# group name -> list of (model, actions). Permission codename = f"{action}_{model}".
GROUPS = {
    "Content managers": [
        ("dish", ["add", "change", "delete", "view"]),
        ("dishcategory", ["add", "change", "delete", "view"]),
    ],
    "Nutritionists": [
        ("meal", ["view"]),
        ("dish", ["view"]),
        ("dishcategory", ["view"]),
        ("nutritiongoal", ["view"]),
        ("recommendation", ["add", "change", "delete", "view"]),
    ],
}


def create_groups(apps, schema_editor):
    # Django normally creates Permission rows only AFTER all migrations ran
    # (post_migrate signal). On a fresh database (and in tests) they don't exist
    # yet, so we create them here first.
    for app_config in apps.get_app_configs():
        app_config.models_module = True
        create_permissions(app_config, verbosity=0)
        app_config.models_module = None

    Group = apps.get_model("auth", "Group")
    Permission = apps.get_model("auth", "Permission")
    for group_name, rules in GROUPS.items():
        group, _ = Group.objects.get_or_create(name=group_name)
        codenames = [f"{action}_{model}" for model, actions in rules for action in actions]
        perms = Permission.objects.filter(content_type__app_label="nutrition", codename__in=codenames)
        group.permissions.set(perms)


def delete_groups(apps, schema_editor):
    apps.get_model("auth", "Group").objects.filter(name__in=GROUPS).delete()


class Migration(migrations.Migration):
    dependencies = [
        ("nutrition", "0001_initial"),
        ("accounts", "0001_initial"),
        ("auth", "0012_alter_user_first_name_max_length"),
        ("contenttypes", "0002_remove_content_type_name"),
    ]

    operations = [migrations.RunPython(create_groups, delete_groups)]
