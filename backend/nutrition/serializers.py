from django.utils import timezone
from rest_framework import serializers

from accounts.serializers import PublicNutritionistSerializer

from .models import Dish, DishCategory, Meal, MealPlanEntry, NutritionGoal, Recommendation


class ClientSerializer(PublicNutritionistSerializer):
    """A nutritionist's client: public profile + today's calories and their daily goal."""

    today_calories = serializers.SerializerMethodField()
    daily_calories = serializers.SerializerMethodField()

    class Meta(PublicNutritionistSerializer.Meta):
        fields = PublicNutritionistSerializer.Meta.fields + ["today_calories", "daily_calories"]

    def get_today_calories(self, user):
        meals = Meal.objects.filter(user=user, eaten_at__date=timezone.localdate()).select_related("dish")
        return round(sum(m.calories for m in meals))

    def get_daily_calories(self, user):
        goal, _ = NutritionGoal.objects.get_or_create(user=user)
        return goal.daily_calories


class DishCategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = DishCategory
        fields = ["id", "name_en", "name_ru", "name_kk"]


class DishSerializer(serializers.ModelSerializer):
    category = DishCategorySerializer(read_only=True)

    class Meta:
        model = Dish
        fields = [
            "id", "category", "name_en", "name_ru", "name_kk", "ml_label", "barcode",
            "calories", "protein", "fat", "carbs", "default_portion_grams", "image",
        ]


class MealSerializer(serializers.ModelSerializer):
    dish_detail = DishSerializer(source="dish", read_only=True)
    calories = serializers.FloatField(read_only=True)
    protein = serializers.FloatField(read_only=True)
    fat = serializers.FloatField(read_only=True)
    carbs = serializers.FloatField(read_only=True)

    class Meta:
        model = Meal
        fields = [
            "id", "dish", "dish_detail", "meal_type", "portion_grams", "photo",
            "ai_confidence", "note", "eaten_at", "created_at",
            "calories", "protein", "fat", "carbs",
        ]
        read_only_fields = ["id", "created_at"]


MAX_PORTION_GRAMS = 2000  # one planned portion; protects the kcal bar from typos (25000 g)


class MealPlanEntrySerializer(serializers.ModelSerializer):
    """One planned dish. portion_grams may be left out: then the dish's default portion is used."""

    dish_detail = DishSerializer(source="dish", read_only=True)
    portion_grams = serializers.IntegerField(min_value=1, max_value=MAX_PORTION_GRAMS, required=False)
    is_logged = serializers.BooleanField(read_only=True)
    calories = serializers.FloatField(read_only=True)
    protein = serializers.FloatField(read_only=True)
    fat = serializers.FloatField(read_only=True)
    carbs = serializers.FloatField(read_only=True)

    class Meta:
        model = MealPlanEntry
        fields = [
            "id", "date", "meal_type", "dish", "dish_detail", "portion_grams", "note",
            "logged_meal", "is_logged", "calories", "protein", "fat", "carbs", "created_at",
        ]
        read_only_fields = ["id", "logged_meal", "created_at"]

    def validate(self, attrs):
        # A logged entry is already in the meal log: changing it here would not change the Meal
        if self.instance is not None and self.instance.is_logged:
            raise serializers.ValidationError("This meal is already logged. Delete it from History to change it.")
        if self.instance is None and "portion_grams" not in attrs:
            attrs["portion_grams"] = attrs["dish"].default_portion_grams
        return attrs


# Allowed daily goals (min, max). The frontend goal editor uses the same numbers (shared/macro-card.ts).
GOAL_LIMITS = {
    "daily_calories": (500, 8000),  # kcal
    "daily_protein": (1, 500),  # g
    "daily_fat": (1, 300),  # g
    "daily_carbs": (1, 1000),  # g
}


class NutritionGoalSerializer(serializers.ModelSerializer):
    class Meta:
        model = NutritionGoal
        fields = [
            "goal_type", "daily_calories", "daily_protein", "daily_fat",
            "daily_carbs", "weight_kg", "updated_at",
        ]
        read_only_fields = ["updated_at"]
        # PositiveIntegerField alone allows 0 and huge numbers: keep the goals realistic
        extra_kwargs = {
            field: {"min_value": low, "max_value": high} for field, (low, high) in GOAL_LIMITS.items()
        }


class RecommendationSerializer(serializers.ModelSerializer):
    nutritionist_name = serializers.CharField(source="nutritionist.username", read_only=True)
    client_name = serializers.CharField(source="client.username", read_only=True)

    class Meta:
        model = Recommendation
        fields = [
            "id", "nutritionist", "nutritionist_name", "client", "client_name",
            "title", "text", "is_read", "created_at",
        ]
        read_only_fields = ["id", "nutritionist", "created_at"]

    def validate_client(self, client):
        request = self.context["request"]
        if client.nutritionist_id != request.user.id:
            raise serializers.ValidationError("You can only write recommendations for your own clients.")
        return client
