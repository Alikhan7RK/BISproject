from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from nutrition.views import my_clients

from .models import Message
from .serializers import MessageSerializer, ThreadSerializer

MAX_HISTORY = 200  # first load of a chat: only the newest messages


def chat_partners(user):
    """
    The ONLY place that decides who may chat with whom: a user and THEIR nutritionist.
    Nutritionist -> their clients (same my_clients() rule as the client pages).
    Anyone else  -> their chosen nutritionist (empty if none).
    """
    if user.is_nutritionist:
        return my_clients(user)
    return User.objects.filter(pk=user.nutritionist_id, role=User.Role.NUTRITIONIST)


def conversation(a, b):
    """All messages between two people, both directions."""
    return Message.objects.filter(Q(sender=a, recipient=b) | Q(sender=b, recipient=a))


def unread_from(sender, recipient):
    return Message.objects.filter(sender=sender, recipient=recipient, read_at__isnull=True)


class ThreadListView(APIView):
    """GET /api/chat/threads/: a nutritionist gets one thread per client, a user the one with their nutritionist."""

    def get(self, request):
        me = request.user
        threads = []
        # One small query pair per partner: a nutritionist has only a handful of clients
        for partner in chat_partners(me).order_by("username"):
            threads.append({
                "user": partner,
                "last_message": conversation(me, partner).order_by("-created_at", "-id").first(),
                "unread": unread_from(partner, me).count(),
            })
        # Newest conversation first; people without messages at the end (alphabetical, sort is stable)
        threads.sort(key=lambda t: t["last_message"].created_at.timestamp() if t["last_message"] else 0,
                     reverse=True)
        return Response(ThreadSerializer(threads, many=True, context={"request": request}).data)


class MessagesView(APIView):
    """
    GET  /api/chat/<other_user_id>/messages/?after=<id>: messages oldest first; marks incoming as read.
         Without ?after: the newest MAX_HISTORY messages. With ?after: only newer ones (polling).
    POST /api/chat/<other_user_id>/messages/ {text}: send a message.
    Someone who is not my chat partner -> 404 (we don't even say the user exists).
    """

    def get_partner(self, request):
        return get_object_or_404(chat_partners(request.user), pk=self.kwargs["other_user_id"])

    def get(self, request, other_user_id):
        partner = self.get_partner(request)
        # I opened the chat: everything the partner sent me is read now
        unread_from(partner, request.user).update(read_at=timezone.now())

        qs = conversation(request.user, partner)
        after = request.query_params.get("after")
        if after:
            try:
                qs = qs.filter(id__gt=int(after))
            except ValueError:
                raise ValidationError({"detail": "after must be a message id."})
            messages = list(qs.order_by("created_at", "id"))
        else:
            messages = list(qs.order_by("-created_at", "-id")[:MAX_HISTORY])[::-1]  # newest N, oldest first
        return Response(MessageSerializer(messages, many=True, context={"request": request}).data)

    def post(self, request, other_user_id):
        partner = self.get_partner(request)
        serializer = MessageSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)  # empty or > 1000 characters -> 400
        serializer.save(sender=request.user, recipient=partner)
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class UnreadCountView(APIView):
    """GET /api/chat/unread_count/ -> {"count": n}: unread messages from my current chat partners (sidebar badge)."""

    def get(self, request):
        count = Message.objects.filter(
            recipient=request.user, read_at__isnull=True, sender__in=chat_partners(request.user)
        ).count()
        return Response({"count": count})
