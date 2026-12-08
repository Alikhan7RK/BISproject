from django.contrib import admin

from .models import Message


@admin.register(Message)
class MessageAdmin(admin.ModelAdmin):
    list_display = ["id", "sender", "recipient", "short_text", "created_at", "read"]
    list_filter = [("read_at", admin.EmptyFieldListFilter), "created_at", "sender__role"]
    search_fields = ["text", "sender__username", "recipient__username"]
    date_hierarchy = "created_at"
    list_select_related = ["sender", "recipient"]
    autocomplete_fields = ["sender", "recipient"]
    list_per_page = 25

    @admin.display(description="Text")
    def short_text(self, obj):
        return obj.text if len(obj.text) <= 60 else obj.text[:60] + "…"

    @admin.display(description="Read", boolean=True, ordering="read_at")
    def read(self, obj):
        return obj.is_read
