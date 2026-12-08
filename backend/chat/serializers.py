from rest_framework import serializers

from accounts.serializers import PublicNutritionistSerializer

from .models import Message


class MessageSerializer(serializers.ModelSerializer):
    # True for messages I sent (the frontend draws them on the right)
    is_mine = serializers.SerializerMethodField()

    class Meta:
        model = Message
        fields = ["id", "sender", "recipient", "text", "created_at", "read_at", "is_mine"]
        read_only_fields = ["sender", "recipient", "created_at", "read_at"]

    def get_is_mine(self, obj) -> bool:
        return obj.sender_id == self.context["request"].user.id


class ThreadSerializer(serializers.Serializer):
    """One conversation in the list: the other person, the newest message, my unread count."""

    user = PublicNutritionistSerializer()  # id, username, names, avatar, bio: fine for clients too
    last_message = MessageSerializer(allow_null=True)
    unread = serializers.IntegerField()
