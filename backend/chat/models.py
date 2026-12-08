from django.conf import settings
from django.db import models
from django.utils import timezone

MAX_MESSAGE_LENGTH = 1000


class Message(models.Model):
    """One chat message between a user and their nutritionist (who may chat is decided in views.py)."""

    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="messages_sent")
    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="messages_received"
    )
    text = models.CharField(max_length=MAX_MESSAGE_LENGTH)
    # default (not auto_now_add) so seed_demo can create a conversation "from yesterday"
    created_at = models.DateTimeField(default=timezone.now)
    # Empty = the recipient has not opened the chat since this message arrived
    read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["created_at", "id"]
        indexes = [models.Index(fields=["recipient", "read_at"])]  # unread counts

    @property
    def is_read(self) -> bool:
        return self.read_at is not None

    def __str__(self):
        return f"{self.sender.username} → {self.recipient.username}: {self.text[:40]}"
