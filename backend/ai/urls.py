from django.urls import path

from .views import AiRecognizeView, CoachView

urlpatterns = [
    path("recognize/", AiRecognizeView.as_view(), name="ai-recognize"),
    path("coach/", CoachView.as_view(), name="ai-coach"),
]
