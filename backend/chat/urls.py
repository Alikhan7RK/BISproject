from django.urls import path

from .views import MessagesView, ThreadListView, UnreadCountView

urlpatterns = [
    path("threads/", ThreadListView.as_view(), name="chat-threads"),
    path("unread_count/", UnreadCountView.as_view(), name="chat-unread-count"),
    path("<int:other_user_id>/messages/", MessagesView.as_view(), name="chat-messages"),
]
