from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin
from django.db.models import Count
from django.utils.html import format_html

from nutrition.models import Recommendation

from .models import User

# Badge colours per role (admin only; the frontend uses CSS variables instead)
ROLE_COLOURS = {
    User.Role.ADMIN: "#B42318",
    User.Role.NUTRITIONIST: "#1F6B45",
    User.Role.USER: "#56665D",
}


class RecommendationInline(admin.TabularInline):
    """Recommendations this user received (shown on the user's page)."""

    model = Recommendation
    fk_name = "client"  # Recommendation has two FKs to User; we show the ones received
    fields = ["title", "nutritionist", "is_read", "created_at"]
    readonly_fields = ["created_at"]
    extra = 0
    show_change_link = True


@admin.register(User)
class UserAdmin(BaseUserAdmin):
    list_display = ["username", "full_name", "email", "role_badge", "nutritionist", "meals_count",
                    "is_staff", "is_active"]
    list_filter = ["role", "is_staff", "groups", "preferred_language", "is_active"]
    search_fields = ["username", "email", "first_name", "last_name"]
    list_select_related = ["nutritionist"]
    list_per_page = 25
    inlines = [RecommendationInline]
    fieldsets = BaseUserAdmin.fieldsets + (
        ("NutriScan", {"fields": ("role", "preferred_language", "nutritionist", "avatar", "bio")}),
    )
    add_fieldsets = BaseUserAdmin.add_fieldsets + (
        ("NutriScan", {"fields": ("role", "preferred_language")}),
    )

    def get_queryset(self, request):
        # Count meals in the same SQL query, so the column is cheap and sortable
        return super().get_queryset(request).annotate(num_meals=Count("meals"))

    @admin.display(description="Name")
    def full_name(self, obj):
        return obj.get_full_name() or "—"

    @admin.display(description="Role", ordering="role")
    def role_badge(self, obj):
        return format_html(
            '<span style="background:{};color:#fff;padding:2px 10px;border-radius:10px;font-size:12px">{}</span>',
            ROLE_COLOURS.get(obj.role, "#56665D"), obj.get_role_display(),
        )

    @admin.display(description="Meals", ordering="num_meals")
    def meals_count(self, obj):
        return obj.num_meals
