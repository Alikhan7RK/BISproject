import csv

from django.contrib import admin
from django.db.models import Count
from django.http import HttpResponse
from django.utils.html import format_html

from accounts.models import User

from .models import Dish, DishCategory, Meal, MealPlanEntry, NutritionGoal, Recommendation


def thumb(image, height=40):
    """Small preview of an ImageField, or a dash when there is no picture."""
    if not image:
        return "—"
    return format_html('<img src="{}" style="height:{}px;border-radius:6px;object-fit:cover">', image.url, height)


def is_nutritionist_staff(request):
    """A nutritionist logged into /admin/ (not a superuser): sees only their own clients' rows."""
    return not request.user.is_superuser and request.user.role == User.Role.NUTRITIONIST


@admin.register(DishCategory)
class DishCategoryAdmin(admin.ModelAdmin):
    list_display = ["name_en", "name_ru", "name_kk", "dish_count"]
    search_fields = ["name_en", "name_ru", "name_kk"]
    list_per_page = 25

    def get_queryset(self, request):
        return super().get_queryset(request).annotate(num_dishes=Count("dishes"))

    @admin.display(description="Dishes", ordering="num_dishes")
    def dish_count(self, obj):
        return obj.num_dishes


@admin.register(Dish)
class DishAdmin(admin.ModelAdmin):
    list_display = ["thumbnail", "name_en", "name_ru", "category", "kcal", "p", "f", "c", "ml_label"]
    list_display_links = ["thumbnail", "name_en"]
    list_filter = ["category", ("ml_label", admin.EmptyFieldListFilter), ("barcode", admin.EmptyFieldListFilter)]
    search_fields = ["search_index", "barcode"]
    list_select_related = ["category"]
    list_per_page = 25
    readonly_fields = ["preview"]
    actions = ["export_csv"]

    def get_search_results(self, request, queryset, search_term):
        # search_index is stored lowercase, so lowercase the term too (works for Cyrillic)
        return super().get_search_results(request, queryset, search_term.lower())

    @admin.display(description="Photo")
    def thumbnail(self, obj):
        return thumb(obj.image)

    @admin.display(description="Preview")
    def preview(self, obj):
        return thumb(obj.image, height=160)

    # Short column titles; values are per 100 g.
    @admin.display(description="kcal/100g", ordering="calories")
    def kcal(self, obj):
        return obj.calories

    @admin.display(description="P", ordering="protein")
    def p(self, obj):
        return obj.protein

    @admin.display(description="F", ordering="fat")
    def f(self, obj):
        return obj.fat

    @admin.display(description="C", ordering="carbs")
    def c(self, obj):
        return obj.carbs

    @admin.action(description="Export selected dishes to CSV")
    def export_csv(self, request, queryset):
        # utf-8-sig adds a BOM so Excel shows Russian/Kazakh names correctly
        response = HttpResponse(content_type="text/csv; charset=utf-8-sig")
        response["Content-Disposition"] = 'attachment; filename="dishes.csv"'
        writer = csv.writer(response)
        writer.writerow(["name_en", "name_ru", "name_kk", "category", "kcal_100g",
                         "protein_g", "fat_g", "carbs_g", "ml_label"])
        for d in queryset.select_related("category"):
            writer.writerow([d.name_en, d.name_ru, d.name_kk, d.category.name_en, d.calories,
                             d.protein, d.fat, d.carbs, d.ml_label or ""])
        return response


@admin.register(Meal)
class MealAdmin(admin.ModelAdmin):
    list_display = ["thumbnail", "user", "dish", "meal_type", "portion_grams", "kcal", "confidence", "eaten_at"]
    list_display_links = ["thumbnail", "dish"]
    list_filter = ["meal_type", "eaten_at", "dish__category"]
    search_fields = ["user__username", "dish__name_en", "note"]
    date_hierarchy = "eaten_at"
    autocomplete_fields = ["dish"]
    list_select_related = ["user", "dish"]
    list_per_page = 25
    readonly_fields = ["preview"]

    def get_queryset(self, request):
        qs = super().get_queryset(request)
        if is_nutritionist_staff(request):
            qs = qs.filter(user__nutritionist=request.user)
        return qs

    @admin.display(description="Photo")
    def thumbnail(self, obj):
        return thumb(obj.photo)

    @admin.display(description="Preview")
    def preview(self, obj):
        return thumb(obj.photo, height=160)

    @admin.display(description="kcal")
    def kcal(self, obj):
        return obj.calories

    @admin.display(description="AI", ordering="ai_confidence")
    def confidence(self, obj):
        # Empty = the user picked the dish manually
        return f"{obj.ai_confidence:.0%}" if obj.ai_confidence is not None else "manual"


@admin.register(MealPlanEntry)
class MealPlanEntryAdmin(admin.ModelAdmin):
    list_display = ["thumbnail", "user", "date", "meal_type", "dish", "portion_grams", "kcal", "logged"]
    list_display_links = ["thumbnail", "dish"]
    list_filter = ["meal_type", "date", ("logged_meal", admin.EmptyFieldListFilter)]
    search_fields = ["user__username", "dish__name_en", "note"]
    date_hierarchy = "date"
    autocomplete_fields = ["dish"]
    raw_id_fields = ["logged_meal"]
    list_select_related = ["user", "dish"]
    list_per_page = 25

    def get_queryset(self, request):
        qs = super().get_queryset(request)
        if is_nutritionist_staff(request):
            qs = qs.filter(user__nutritionist=request.user)
        return qs

    @admin.display(description="Photo")
    def thumbnail(self, obj):
        return thumb(obj.dish.image)

    @admin.display(description="kcal")
    def kcal(self, obj):
        return obj.calories

    @admin.display(description="Logged", boolean=True)
    def logged(self, obj):
        return obj.is_logged


@admin.register(NutritionGoal)
class NutritionGoalAdmin(admin.ModelAdmin):
    list_display = ["user", "goal_type", "daily_calories", "daily_protein", "daily_fat", "daily_carbs", "updated_at"]
    list_filter = ["goal_type"]
    search_fields = ["user__username"]
    list_select_related = ["user"]
    list_per_page = 25

    def get_queryset(self, request):
        qs = super().get_queryset(request)
        if is_nutritionist_staff(request):
            qs = qs.filter(user__nutritionist=request.user)
        return qs


@admin.register(Recommendation)
class RecommendationAdmin(admin.ModelAdmin):
    list_display = ["title", "nutritionist", "client", "is_read", "created_at"]
    list_filter = ["is_read", "nutritionist"]
    search_fields = ["title", "text", "client__username", "nutritionist__username"]
    date_hierarchy = "created_at"
    list_select_related = ["nutritionist", "client"]
    list_per_page = 25

    def get_queryset(self, request):
        qs = super().get_queryset(request)
        if is_nutritionist_staff(request):
            qs = qs.filter(nutritionist=request.user)
        return qs

    def get_readonly_fields(self, request, obj=None):
        # A nutritionist always writes as themselves
        return ["nutritionist"] if is_nutritionist_staff(request) else []

    def formfield_for_foreignkey(self, db_field, request, **kwargs):
        # A nutritionist can only pick their own clients
        if db_field.name == "client" and is_nutritionist_staff(request):
            kwargs["queryset"] = request.user.clients.all()
        return super().formfield_for_foreignkey(db_field, request, **kwargs)

    def save_model(self, request, obj, form, change):
        if is_nutritionist_staff(request):
            obj.nutritionist = request.user
        super().save_model(request, obj, form, change)
