import logging
import os
import sys
import threading

from django.apps import AppConfig

logger = logging.getLogger("ml")


def _warm_up():
    """Load the CNN once in the background, so the first photo is recognized fast."""
    from .predictor import FoodPredictor, ModelNotReady

    try:
        predictor = FoodPredictor.get()
        logger.info("Food model ready (%s, %d classes)", predictor.arch, len(predictor.classes))
    except ModelNotReady as exc:
        logger.warning("Food model not loaded: %s", exc)
    except Exception:
        logger.exception("Food model failed to load")


class MlConfig(AppConfig):
    name = "ml"

    def ready(self):
        # Only for "manage.py runserver" (not tests, migrate, shell...).
        # The autoreloader starts Django twice; RUN_MAIN=true marks the process that serves requests.
        is_runserver = len(sys.argv) > 1 and sys.argv[1] == "runserver"
        serving = os.environ.get("RUN_MAIN") == "true" or "--noreload" in sys.argv
        if is_runserver and serving:
            # daemon thread: does not block startup and does not stop Ctrl+C
            threading.Thread(target=_warm_up, name="food-model-warm-up", daemon=True).start()
