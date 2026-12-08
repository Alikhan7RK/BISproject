"""
The ONLY place in the project that talks to Google Gemini (google-genai SDK).

Reliability rules (the demo must never hang or crash because of Gemini):
- models are tried in order: GEMINI_MODEL, then GEMINI_FALLBACK_MODEL (comma-separated);
- the WHOLE chain has a time budget (budget_s, e.g. 15 s for the coach); when it is spent we
  stop and the caller falls back (basic coach / our own CNN). One request: at most 10 s;
- 503 or a short 429: wait 1 s, the same model once more, then the next model;
- daily quota used up (429 "per day", free tier = 20 requests a day per model): next model,
  and the model is skipped on later calls until the quota resets (00:00 Pacific time);
- "thinking level not supported" (400): the same model again with "low" thinking;
- other errors (unknown model, timeout, empty answer): next model.
If no model answers -> GeminiUnavailable (views: recognize 503, coach basic tips).

Tests never call the network: they patch _client().
"""

import logging
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings

logger = logging.getLogger("ai")

# Gemini 3 models "think" before answering. "minimal" = almost no thinking = fastest, cheapest.
# Some models (e.g. gemini-3.8-flash) reject "minimal" with a 400: then that model is asked
# again with THINKING_LEVEL_FALLBACK.
THINKING_LEVEL = "minimal"
THINKING_LEVEL_FALLBACK = "low"
RETRY_CODES = (429, 503)  # overloaded / too many requests: worth trying again
RETRY_DELAY_S = 1
MIN_REQUEST_S = 2  # less time left than this in the budget: don't start another request
QUOTA_TIMEZONE = ZoneInfo("America/Los_Angeles")  # Gemini daily quotas reset at midnight Pacific


class GeminiUnavailable(Exception):
    """Gemini could not answer. The message is safe to show to the user."""


_cache = {"key": None, "client": None}
# model name -> when its daily quota comes back (aware datetime). In memory, per process.
_out_of_quota_until = {}


def _client():
    """One SDK client per process (re-created only if the key changes)."""
    from google import genai

    key = settings.GEMINI_API_KEY
    if _cache["client"] is None or _cache["key"] != key:
        _cache["client"] = genai.Client(api_key=key)  # plain Google AI Studio key (no Vertex AI)
        _cache["key"] = key
    return _cache["client"]


def _clock() -> float:
    """Seconds, only for measuring durations (tests replace it with a fake clock)."""
    return time.monotonic()


def _pacific_now() -> datetime:
    return datetime.now(QUOTA_TIMEZONE)


def _next_quota_reset(now: datetime) -> datetime:
    """The next 00:00 Pacific time after `now`."""
    return (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)


def _config(system, max_tokens, json_schema, thinking_level, timeout_s):
    from google.genai import types

    config = types.GenerateContentConfig(
        system_instruction=system,
        max_output_tokens=max_tokens,
        temperature=0.3,  # low = stable, factual answers
        thinking_config=types.ThinkingConfig(thinking_level=thinking_level),
        http_options=types.HttpOptions(timeout=int(timeout_s * 1000)),  # this request only, milliseconds
    )
    if json_schema is not None:
        # Gemini must answer with JSON that matches this schema
        config.response_mime_type = "application/json"
        config.response_json_schema = json_schema
    return config


def generate(contents, *, system, max_tokens, budget_s, json_schema=None) -> str:
    """Ask the model chain within budget_s seconds and return the answer text. Raises GeminiUnavailable."""
    if not settings.GEMINI_API_KEY:
        raise GeminiUnavailable("AI is not configured on the server (no GEMINI_API_KEY).")

    from google.genai import errors

    client = _client()
    models = model_chain()
    start = _clock()
    deadline = start + budget_s
    out_of_quota = 0

    for model in models:
        until = _out_of_quota_until.get(model)
        if until and _pacific_now() < until:
            logger.info("Gemini %s skipped: daily quota used up until %s", model, until.isoformat())
            out_of_quota += 1
            continue

        thinking = THINKING_LEVEL
        retried_busy = False
        while True:
            left = deadline - _clock()
            if left < MIN_REQUEST_S:
                logger.warning("Gemini time budget of %s s spent after %.1f s", budget_s, _clock() - start)
                raise GeminiUnavailable("AI took too long to answer. Please try again.")
            timeout_s = min(settings.GEMINI_MODEL_TIMEOUT_S, left)
            config = _config(system, max_tokens, json_schema, thinking, timeout_s)
            asked = _clock()
            try:
                response = client.models.generate_content(model=model, contents=contents, config=config)
            except errors.APIError as exc:
                if thinking != THINKING_LEVEL_FALLBACK and _thinking_not_supported(exc):
                    logger.warning("Gemini %s does not support thinking '%s', trying '%s'",
                                   model, thinking, THINKING_LEVEL_FALLBACK)
                    thinking = THINKING_LEVEL_FALLBACK
                    continue
                if _is_daily_quota(exc):
                    _out_of_quota_until[model] = _next_quota_reset(_pacific_now())
                    logger.warning("Gemini %s: daily quota used up, skipped until 00:00 Pacific: %.200s",
                                   model, exc.message)
                    out_of_quota += 1
                    break
                if exc.code in RETRY_CODES and not retried_busy and deadline - _clock() > RETRY_DELAY_S + MIN_REQUEST_S:
                    logger.warning("Gemini %s busy (%s), retry in %s s: %.200s", model, exc.code, RETRY_DELAY_S, exc.message)
                    retried_busy = True
                    time.sleep(RETRY_DELAY_S)
                    continue
                logger.warning("Gemini %s failed (%s) after %.1f s: %.300s", model, exc.code, _clock() - asked, exc.message)
                break
            except Exception as exc:  # timeout, no internet...: try the next model while time is left
                logger.warning("Gemini %s request failed after %.1f s: %r", model, _clock() - asked, exc)
                break

            text = (response.text or "").strip()
            if not text:  # e.g. all output tokens went to thinking: try the next model
                logger.warning("Gemini %s returned an empty answer", model)
                break
            logger.info("Gemini answered with %s in %.1f s (request %.1f s)", model, _clock() - start, _clock() - asked)
            return text

    if out_of_quota == len(models):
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


def _thinking_not_supported(exc) -> bool:
    """400 "Thinking level MINIMAL is not supported for this model"."""
    return exc.code == 400 and "thinking" in str(exc.message).lower()


def _is_daily_quota(exc) -> bool:
    """429 because the requests-PER-DAY quota is used up (free tier: 20 a day per model)."""
    if exc.code != 429:
        return False
    text = f"{exc.message} {exc.details}".lower()
    return "perday" in text or "per day" in text
