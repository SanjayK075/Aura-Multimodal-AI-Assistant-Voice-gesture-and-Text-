"""Chooses and builds the LLM provider from settings."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, AsyncIterator, Callable

import httpx

from ..config import Settings
from .base import ChatMessage, LLMError, LLMEvent, LLMProvider, ToolSpec, TurnEnd
from .demo import DemoProvider
from .gemini import GeminiProvider
from .openai_compat import GROQ_BASE_URL, OpenAICompatProvider

log = logging.getLogger("aura.llm")

# A question one provider refuses on safety grounds isn't taken shopping to another.
# Every other failure can be specific to one provider, "bad request" included:
# they accept different sizes and schemas.
_NO_FALLBACK_KINDS = {"blocked"}


class FallbackProvider:
    """Tries providers in order, moving on when one is rate limited or down.

    Free tiers run out mid-demo; with both a Gemini and a Groq key configured
    the assistant keeps answering. It only switches before any text has been
    streamed, so the user never sees half an answer from each.

    A provider that just failed is rested for a while (a simple circuit
    breaker): the following requests go straight to the next one instead of
    paying for a doomed call first. It is tried again once its rest is over.

    A provider that accepts the request and then says nothing is given up on
    after `first_reply_seconds`, but only while a healthy one is waiting.
    """

    DEFAULT_REST_SECONDS = 30.0
    DAILY_REST_SECONDS = 3600.0  # daily allowances: look again every hour
    SETUP_REST_SECONDS = 600.0  # a bad key or a retired model won't fix itself in a minute

    def __init__(
        self,
        providers: list[LLMProvider],
        clock: Callable[[], float] = time.monotonic,
        first_reply_seconds: float = 12.0,
    ) -> None:
        if not providers:
            raise ValueError("FallbackProvider needs at least one provider")
        self.providers = providers
        self.active = providers[0]
        self._clock = clock
        self.first_reply_seconds = first_reply_seconds
        # Keyed by the provider object, not its name: two Gemini keys are both
        # called "gemini" but have separate quotas.
        self._resting_until: dict[int, float] = {}

    def _order(self) -> list[LLMProvider]:
        """Healthy providers first, in their configured order; resting ones as a last resort."""
        rested = [p for p in self.providers if not self._is_resting(p)]
        resting = [p for p in self.providers if self._is_resting(p)]
        # Among the resting, the one due back soonest is the best bet.
        return rested + sorted(resting, key=lambda p: self._resting_until[id(p)])

    def _is_resting(self, provider: LLMProvider) -> bool:
        return self._resting_until.get(id(provider), 0) > self._clock()

    def _rest(self, provider: LLMProvider, error: LLMError) -> None:
        if error.permanent or error.kind == "bad_request":
            return  # about this one request, not about the provider
        if error.daily:
            seconds = self.DAILY_REST_SECONDS
        elif error.kind in ("auth", "model"):
            seconds = self.SETUP_REST_SECONDS
        else:
            seconds = error.retry_after or self.DEFAULT_REST_SECONDS
        self._resting_until[id(provider)] = self._clock() + seconds

    @property
    def name(self) -> str:
        return self.active.name

    @property
    def model(self) -> str:
        return self.active.model

    async def stream(
        self,
        system: str,
        messages: list[ChatMessage],
        tools: list[ToolSpec],
        context: dict[str, Any] | None = None,
        tool_choice: str | None = None,
    ) -> AsyncIterator[LLMEvent]:
        order = self._order()
        failures: list[tuple[str, LLMError]] = []
        for index, provider in enumerate(order):
            is_last = index == len(order) - 1
            # Only hurry a silent provider along when there is a healthy one to move to.
            patience: float | None = None
            if not is_last and not self._is_resting(order[index + 1]):
                # A forced tool call (a plan) arrives in one piece at the end, so it needs longer.
                patience = self.first_reply_seconds * (2 if tool_choice else 1)
            emitted = False
            events = provider.stream(system, messages, tools, context, tool_choice)
            try:
                while True:
                    try:
                        event = await asyncio.wait_for(anext(events), None if emitted else patience)
                    except StopAsyncIteration:
                        break
                    except TimeoutError:
                        raise LLMError(f"{provider.name} took too long to start replying.", kind="network") from None
                    if not emitted and not is_last and isinstance(event, TurnEnd) and not (
                        event.message.text or event.message.tool_calls
                    ):
                        raise LLMError(f"{provider.name} sent an empty reply.", kind="server")
                    emitted = True
                    self.active = provider
                    yield event
                self._resting_until.pop(id(provider), None)
                return
            except LLMError as error:
                log.warning("LLM provider %s failed (%s, status %s): %s", provider.name, error.kind, error.status, error)
                failures.append((provider.name, error))
                self._rest(provider, error)
                if emitted or error.kind in _NO_FALLBACK_KINDS:
                    raise
                if is_last:
                    if len(failures) == 1:
                        raise
                    raise _summary(failures) from error
            finally:
                await events.aclose()


def _summary(failures: list[tuple[str, LLMError]]) -> LLMError:
    """One error for a chain that failed throughout. It says what every provider
    said, and carries the most hopeful one's timing so a short wait can be retried."""
    detail = " ".join(dict.fromkeys(f"[{name}] {error}" for name, error in failures))
    hopeful = [error for _, error in failures if error.retryable]
    best = min(hopeful, key=lambda e: e.retry_after or 0) if hopeful else failures[-1][1]
    return LLMError(
        detail, kind=best.kind, status=best.status, retry_after=best.retry_after,
        daily=best.daily, permanent=best.permanent,
    )


def _gemini(settings: Settings, client: httpx.AsyncClient) -> GeminiProvider:
    return GeminiProvider(
        api_key=settings.gemini_api_key,
        model=settings.gemini_model,
        client=client,
        max_output_tokens=settings.llm_max_output_tokens,
        thinking_level=settings.gemini_thinking_level,
        base_url=settings.gemini_base_url,
    )


def _groq(settings: Settings, client: httpx.AsyncClient) -> OpenAICompatProvider:
    extra: dict[str, Any] = {"max_completion_tokens": settings.llm_max_output_tokens}
    if settings.groq_reasoning_effort:
        extra["reasoning_effort"] = settings.groq_reasoning_effort
    return OpenAICompatProvider(
        name="groq",
        base_url=GROQ_BASE_URL,
        api_key=settings.groq_api_key,
        model=settings.groq_model,
        client=client,
        extra_body=extra,
        label="Groq",
        env_prefix="GROQ",
    )


def _openai_compat(settings: Settings, client: httpx.AsyncClient) -> OpenAICompatProvider:
    return OpenAICompatProvider(
        name="openai_compat",
        base_url=settings.openai_compat_base_url,
        api_key=settings.openai_compat_api_key,
        model=settings.openai_compat_model,
        client=client,
        extra_body={"max_tokens": settings.llm_max_output_tokens},
        label="The model server",
        env_prefix="OPENAI_COMPAT",
    )


def _keys(value: str) -> list[str]:
    """GEMINI_API_KEY may hold several keys separated by commas, each from its own
    Google account, so each has its own free quota."""
    return [k.strip() for k in (value or "").split(",") if k.strip()]


def _per_key(settings: Settings, client: httpx.AsyncClient, field: str, make) -> list[LLMProvider]:
    return [make(settings.model_copy(update={field: key}), client) for key in _keys(getattr(settings, field))]


def build_fast_provider(
    settings: Settings, client: httpx.AsyncClient, main: LLMProvider
) -> LLMProvider | None:
    """A small fast model for quick questions, falling back to the main chain.

    Off unless GROQ_FAST_MODEL and a Groq key are set.
    """
    keys = _keys(settings.groq_api_key)
    if not settings.groq_fast_model or not keys:
        return None
    fast = OpenAICompatProvider(
        name="groq-fast",
        base_url=GROQ_BASE_URL,
        api_key=keys[0],
        model=settings.groq_fast_model,
        client=client,
        # Short answers only: a lower ceiling keeps it quick and leaves no room for rambling.
        extra_body={"max_completion_tokens": min(1024, settings.llm_max_output_tokens)},
        label="Groq",
        env_prefix="GROQ",
    )
    return FallbackProvider([fast, main], first_reply_seconds=settings.llm_first_reply_seconds)


def build_provider(settings: Settings, client: httpx.AsyncClient) -> LLMProvider:
    """Return the provider named by LLM_PROVIDER.

    auto: every provider that has a key, Gemini first, each falling back to the
    next. With no keys at all, the demo router.
    """
    choice = settings.llm_provider or "auto"

    if choice == "demo":
        return DemoProvider()
    if choice == "gemini":
        if not settings.gemini_api_key:
            raise ValueError("LLM_PROVIDER=gemini but GEMINI_API_KEY is empty in backend/.env")
        found = _per_key(settings, client, "gemini_api_key", _gemini)
        return found[0] if len(found) == 1 else FallbackProvider(found, first_reply_seconds=settings.llm_first_reply_seconds)
    if choice == "groq":
        if not settings.groq_api_key:
            raise ValueError("LLM_PROVIDER=groq but GROQ_API_KEY is empty in backend/.env")
        found = _per_key(settings, client, "groq_api_key", _groq)
        return found[0] if len(found) == 1 else FallbackProvider(found, first_reply_seconds=settings.llm_first_reply_seconds)
    if choice == "openai_compat":
        if not (settings.openai_compat_base_url and settings.openai_compat_model):
            raise ValueError(
                "LLM_PROVIDER=openai_compat needs OPENAI_COMPAT_BASE_URL and OPENAI_COMPAT_MODEL"
            )
        return _openai_compat(settings, client)
    if choice != "auto":
        raise ValueError(
            f"Unknown LLM_PROVIDER '{choice}'. Use auto, gemini, groq, openai_compat or demo."
        )

    available: list[LLMProvider] = []
    available.extend(_per_key(settings, client, "gemini_api_key", _gemini))
    available.extend(_per_key(settings, client, "groq_api_key", _groq))
    if settings.openai_compat_base_url and settings.openai_compat_model:
        available.append(_openai_compat(settings, client))
    if not available:
        return DemoProvider()
    if len(available) == 1:
        return available[0]
    return FallbackProvider(available, first_reply_seconds=settings.llm_first_reply_seconds)


__all__ = [
    "ChatMessage",
    "DemoProvider",
    "FallbackProvider",
    "build_fast_provider",
    "GeminiProvider",
    "LLMError",
    "LLMProvider",
    "OpenAICompatProvider",
    "ToolSpec",
    "build_provider",
]
