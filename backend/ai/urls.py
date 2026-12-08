from django.urls import path

from .views import AiDishCreateView, AiLabelView, AiRecognizeView, CoachView

urlpatterns = [
    path("recognize/", AiRecognizeView.as_view(), name="ai-recognize"),
    path("dishes/", AiDishCreateView.as_view(), name="ai-dishes"),
    path("coach/", CoachView.as_view(), name="ai-coach"),
    path("label/", AiLabelView.as_view(), name="ai-label"),
]
