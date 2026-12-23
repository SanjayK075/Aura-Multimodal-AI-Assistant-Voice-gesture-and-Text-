"""What happens when things go wrong: a provider hits its limit, hangs or replies
with nothing, or the database is asleep. Aura should keep answering."""
from __future__ import annotations

import asyncio

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.db import Database
from app.llm import FallbackProvider
from app.llm.base import ChatMessage, LLMError, TextDelta, TurnEnd
from app.llm.gemini import GeminiProvider
from app.llm.openai_compat import OpenAICompatProvider
from app.main import create_app

from .conftest import make_settings, parse_sse


class Scripted:
    """Plays one scripted step per call: text, "" for an empty reply, an error, or "hang"."""

    def __init__(self, name, *script):
        self.name, self.model, self.script, self.calls = name, f"{name}-model", list(script), 0

    async def stream(self, system, messages, tools, context=None, tool_choice=None):
        self.calls += 1
        step = self.script.pop(0) if len(self.script) > 1 else self.script[0]
        if isinstance(step, Exception):
            raise step
        if step == "hang":
            await asyncio.sleep(30)
        if step:
            yield TextDelta(step)
        yield TurnEnd(ChatMessage("assistant", text=step, raw_provider=self.name))


async def say(provider, **kwargs):
    text = ""
    async for event in provider.stream("s", [ChatMessage("user", "q")], [], None, **kwargs):
        if isinstance(event, TextDelta):
            text += event.text
    return text


# ---- switching between providers ---------------------------------------------


async def test_a_second_key_for_the_same_provider_is_not_rested_with_the_first():
    """Two Gemini keys share a name. When key 1 runs out, key 2 must stay first in line."""
    key1 = Scripted("gemini", LLMError("quota", kind="rate_limit", retry_after=60))
    key2, groq = Scripted("gemini", "from key 2"), Scripted("groq", "from groq")
    chain = FallbackProvider([key1, key2, groq])
    assert [await say(chain) for _ in range(3)] == ["from key 2"] * 3
    assert (key1.calls, key2.calls, groq.calls) == (1, 3, 0)


async def test_a_request_too_big_for_one_provider_goes_to_the_next():
    chain = FallbackProvider([Scripted("groq", LLMError("too large", kind="bad_request", status=413)), Scripted("gemini", "ok")])
    assert await say(chain) == "ok"


async def test_groq_says_too_large_for_its_token_limit():
    payload = {"error": {"message": "Request too large for model `x` on tokens per minute (TPM): Limit 8000, Requested 9100", "code": "rate_limit_exceeded"}}
    client = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(413, json=payload)))
    with pytest.raises(LLMError) as info:
        await say(OpenAICompatProvider("groq", "http://x", "k", "m", client, label="Groq"))
    assert info.value.kind == "rate_limit" and not info.value.retryable  # the same request can never fit


async def test_a_provider_that_hangs_is_abandoned_quickly():
    hung, good = Scripted("gemini", "hang"), Scripted("groq", "ok")
    chain = FallbackProvider([hung, good], first_reply_seconds=0.05)
    assert await asyncio.wait_for(say(chain), 2) == "ok"
    assert await say(chain) == "ok" and hung.calls == 1  # and rested afterwards


async def test_a_slow_provider_is_not_cut_off_when_nothing_healthy_is_left():
    class Slow(Scripted):
        async def stream(self, *args, **kwargs):
            await asyncio.sleep(0.15)
            async for event in super().stream(*args, **kwargs):
                yield event

    slow = Slow("gemini", "slow but fine")
    out = Scripted("groq", LLMError("quota", kind="rate_limit", retry_after=600))
    chain = FallbackProvider([out, slow], first_reply_seconds=0.05)
    assert await say(chain) == "slow but fine"
    chain = FallbackProvider([slow, out], first_reply_seconds=0.05)
    chain._rest(out, LLMError("quota", kind="rate_limit", retry_after=600))
    assert await say(chain) == "slow but fine"


async def test_an_empty_reply_counts_as_a_failure():
    chain = FallbackProvider([Scripted("gemini", ""), Scripted("groq", "ok")])
    assert await say(chain) == "ok"


async def test_a_used_up_day_is_rested_for_much_longer_than_a_busy_minute():
    now = [0.0]
    daily = LLMError("day", kind="rate_limit", retry_after=20, daily=True)
    first, second = Scripted("gemini", daily, "back"), Scripted("groq", "ok")
    chain = FallbackProvider([first, second], clock=lambda: now[0])
    await say(chain)
    now[0] = 600
    assert await say(chain) == "ok" and first.calls == 1
    now[0] = 4000
    assert await say(chain) == "back"


async def test_gemini_reports_a_used_up_day():
    payload = {"error": {"code": 429, "message": "quota", "details": [
        {"violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},
        {"retryDelay": "31s"},
    ]}}
    client = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(429, json=payload)))
    with pytest.raises(LLMError) as info:
        await say(GeminiProvider("k", "m", client))
    assert info.value.daily and not info.value.retryable and "today" in info.value.message


# ---- when every model is out ---------------------------------------------------


def chat(client, message, **extra):
    response = client.post("/api/chat", json={"message": message, **extra}, headers={"X-Client-Id": "browser-aaaa-1111"})
    assert response.status_code == 200, response.text
    return parse_sse(response.text)


def test_live_data_still_works_when_every_model_is_out_of_quota():
    out = Scripted("gemini", LLMError("quota", kind="rate_limit", retry_after=60))
    with TestClient(create_app(make_settings(), provider=out)) as client:
        events = chat(client, "What's the weather in Chennai?")
        assert events[-1][0] == "done" and "Chennai" in events[-1][1]["text"]
        assert "free limit" in events[-1][1]["text"]
        assert any(name == "tool" for name, _ in events)
        # A question that needs a real model still gets the honest error.
        assert chat(client, "Write me a poem about rivers")[-1][0] == "error"


def test_a_failed_plan_falls_back_to_the_plain_loop():
    class NoPlans(Scripted):
        async def stream(self, system, messages, tools, context=None, tool_choice=None):
            if tool_choice:
                raise LLMError("can't force tools", kind="bad_request", status=400)
            async for event in super().stream(system, messages, tools, context):
                yield event

    with TestClient(create_app(make_settings(), provider=NoPlans("groq", "a plain answer"))) as client:
        assert chat(client, "compare Pune and Delhi", mode="plan")[-1][1]["text"] == "a plain answer"


# ---- when the database is away ---------------------------------------------------


class Asleep(Database):
    def __init__(self):
        super().__init__("sqlite://")
        self.asleep = True
        real = self._session
        def session():
            if self.asleep:
                raise OperationalError("connect", {}, Exception("server is asleep"))
            return real()
        self._session = session


def test_chat_answers_while_the_database_is_down():
    db = Asleep()
    with TestClient(create_app(make_settings(), database=db)) as client:
        events = chat(client, "weather in Tokyo")
        assert events[-1][0] == "done" and "Tokyo" in events[-1][1]["text"]
        listing = client.get("/api/conversations", headers={"X-Client-Id": "browser-aaaa-1111"})
        assert listing.status_code == 503 and "history" in listing.json()["message"].lower()


def test_an_unreachable_postgres_does_not_stop_the_server_starting():
    with TestClient(create_app(make_settings(database_url="postgresql://u:p@127.0.0.1:9/x"))) as client:
        assert client.get("/api/health").json() == {"status": "ok"}
        assert chat(client, "weather in Tokyo")[-1][0] == "done"


def test_uptime_monitors_may_use_head():
    with TestClient(create_app(make_settings())) as client:
        assert client.head("/api/health").status_code == 200
