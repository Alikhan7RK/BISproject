"""
The ONLY place in the project that talks to Google Gemini (google-genai SDK).

Reliability rules (the demo must never hang or crash because of Gemini):
- every request has a timeout (settings.GEMINI_TIMEOUT_S);
- Gemini overloaded (503) or rate limit (429): wait 1 s, try the same model once more,
  then the fallback models (settings.GEMINI_FALLBACK_MODEL, comma-separated) one by one, the same way;
- daily quota used up (429 "per day", free tier = 20 requests a day per model): no retry,
  straight to the next model, which has its own quota;
- anything else (no key, bad request, timeout, empty answer) -> GeminiUnavailable,
  which the views turn into 503 {"detail": ...}. The frontend then shows a calm message.

Tests never call the network: they patch _client().
"""

import logging
import time

from django.conf import settings

logger = logging.getLogger("ai")

# Gemini 3 models "think" before answering. "minimal" = almost no thinking = fastest, cheapest.
THINKING_LEVEL = "minimal"
RETRY_CODES = (429, 503)  # overloaded / too many requests: worth trying again
RETRY_DELAY_S = 1


class GeminiUnavailable(Exception):
    """Gemini could not answer. The message is safe to show to the user."""


_cache = {"key": None, "client": None}


def _client():
    """One SDK client per process (re-created only if the key changes)."""
    from google import genai
    from google.genai import types

    key = settings.GEMINI_API_KEY
    if _cache["client"] is None or _cache["key"] != key:
        _cache["client"] = genai.Client(
            api_key=key,  # plain Google AI Studio key (no Vertex AI)
            http_options=types.HttpOptions(timeout=settings.GEMINI_TIMEOUT_S * 1000),  # milliseconds
        )
        _cache["key"] = key
    return _cache["client"]


def _config(system, max_tokens, json_schema):
    from google.genai import types

    config = types.GenerateContentConfig(
        system_instruction=system,
        max_output_tokens=max_tokens,
        temperature=0.3,  # low = stable, factual answers
        thinking_config=types.ThinkingConfig(thinking_level=THINKING_LEVEL),
    )
    if json_schema is not None:
        # Gemini must answer with JSON that matches this schema
        config.response_mime_type = "application/json"
        config.response_json_schema = json_schema
    return config


def generate(contents, *, system, max_tokens, json_schema=None) -> str:
    """Send one request to Gemini and return the answer text. Raises GeminiUnavailable."""
    if not settings.GEMINI_API_KEY:
        raise GeminiUnavailable("AI is not configured on the server (no GEMINI_API_KEY).")

    from google.genai import errors

    client = _client()
    config = _config(system, max_tokens, json_schema)
    models = model_chain()
    out_of_quota = []

    for model in models:
        # Each model: one try + one retry after 1 s. A used-up DAILY quota is not retried:
        # it will not come back in 1 s, so we go straight to the next model (own quota).
        for attempt in (1, 2):
            if attempt == 2:
                time.sleep(RETRY_DELAY_S)
            try:
                response = client.models.generate_content(model=model, contents=contents, config=config)
            except errors.APIError as exc:
                if exc.code not in RETRY_CODES:
                    logger.error("Gemini %s error %s: %.300s", model, exc.code, exc.message)
                    raise GeminiUnavailable("AI service error. Please try again later.") from exc
                if _is_daily_quota(exc):
                    logger.warning("Gemini %s: daily quota used up: %.300s", model, exc.message)
                    out_of_quota.append(model)
                    break
                logger.warning("Gemini %s busy (%s), attempt %d: %.200s", model, exc.code, attempt, exc.message)
                continue
            except Exception as exc:  # timeout, no internet, ...
                logger.exception("Gemini %s request failed", model)
                raise GeminiUnavailable("AI service is not reachable right now.") from exc

            text = (response.text or "").strip()
            if not text:
                logger.error("Gemini %s returned an empty answer", model)
                raise GeminiUnavailable("AI returned an empty answer. Please try again.")
            logger.info("Gemini answered with %s", model)
            return text

    if len(out_of_quota) == len(models):
        raise GeminiUnavailable("AI daily limit of the API key is used up. Please try again tomorrow.")
    raise GeminiUnavailable("AI service is busy right now. Please try again in a minute.")


def model_chain() -> list[str]:
    """GEMINI_MODEL, then every model of the comma-separated GEMINI_FALLBACK_MODEL, in order, no repeats."""
    names = [settings.GEMINI_MODEL, *settings.GEMINI_FALLBACK_MODEL.split(",")]
    chain = []
    for name in (n.strip() for n in names):
        if name and name not in chain:
            chain.append(name)
    return chain


def _is_daily_quota(exc) -> bool:
    """429 because the requests-PER-DAY quota is used up (free tier: 20 a day per model)."""
    if exc.code != 429:
        return False
    text = f"{exc.message} {exc.details}".lower()
    return "perday" in text or "per day" in text
