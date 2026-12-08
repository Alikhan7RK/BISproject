"""
The ONLY place in the project that talks to Google Gemini (google-genai SDK).

Reliability rules (the demo must never hang or crash because of Gemini):
- every request has a timeout (settings.GEMINI_TIMEOUT_S);
- Gemini overloaded (503) or rate limit (429): wait 1 s, try the same model once more,
  then try the fallback model (settings.GEMINI_FALLBACK_MODEL);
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
    primary, fallback = settings.GEMINI_MODEL, settings.GEMINI_FALLBACK_MODEL
    # primary, primary again after 1 s, then the fallback model
    attempts = [primary, primary] + ([fallback] if fallback and fallback != primary else [])

    for i, model in enumerate(attempts):
        if i == 1:
            time.sleep(RETRY_DELAY_S)
        try:
            response = client.models.generate_content(model=model, contents=contents, config=config)
        except errors.APIError as exc:
            if exc.code in RETRY_CODES:
                logger.warning("Gemini %s busy (%s), attempt %d/%d", model, exc.code, i + 1, len(attempts))
                continue
            logger.error("Gemini %s error %s: %s", model, exc.code, exc)
            raise GeminiUnavailable("AI service error. Please try again later.") from exc
        except Exception as exc:  # timeout, no internet, ...
            logger.exception("Gemini %s request failed", model)
            raise GeminiUnavailable("AI service is not reachable right now.") from exc

        text = (response.text or "").strip()
        if not text:
            logger.error("Gemini %s returned an empty answer", model)
            raise GeminiUnavailable("AI returned an empty answer. Please try again.")
        logger.info("Gemini answered with %s", model)
        return text

    raise GeminiUnavailable("AI service is busy right now. Please try again in a minute.")
