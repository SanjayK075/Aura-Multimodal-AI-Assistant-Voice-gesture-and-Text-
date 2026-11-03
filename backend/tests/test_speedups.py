"""Speed-ups: remembered place lookups, smaller tool lists, and the fast model for simple turns."""
from __future__ import annotations

import httpx

from app.tools.geo import geocode
from .conftest import make_ctx


async def test_a_place_is_looked_up_once():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(200, json={"results": [
            {"name": "Vellore", "admin1": "Tamil Nadu", "country": "India", "latitude": 12.9, "longitude": 79.1, "timezone": "Asia/Kolkata"}
        ]})

    ctx = make_ctx(handler)
    first = await geocode(ctx, "Vellore")
    second = await geocode(ctx, "  vellore ")
    assert first == second and first["name"] == "Vellore"
    assert len(calls) == 1


async def test_an_unknown_place_is_not_remembered():
    answers = iter([{"results": []}, {"results": [{"name": "Ooty", "latitude": 11.4, "longitude": 76.7}]}])

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=next(answers))

    ctx = make_ctx(handler)
    try:
        await geocode(ctx, "Ooty")
    except Exception:
        pass
    assert (await geocode(ctx, "Ooty"))["name"] == "Ooty"


def test_quick_questions_are_short_single_steps():
    from app.agent.routing import is_quick

    assert is_quick("weather in Vellore")
    assert is_quick("who is Sundar Pichai?")
    assert not is_quick("compare the weather in Pune and Delhi, then recommend one")  # a plan
    assert not is_quick("write a python function to reverse a list")  # needs depth
    assert not is_quick("explain in detail how transformers work")
    assert not is_quick("tell me " + "about this " * 30)  # long


def test_fast_model_is_off_unless_configured():
    from app.llm import FallbackProvider, build_fast_provider, build_provider
    from .conftest import make_settings

    client = httpx.AsyncClient()
    plain = make_settings(llm_provider="auto", groq_api_key="g1")
    main = build_provider(plain, client)
    assert build_fast_provider(plain, client, main) is None

    fast_settings = make_settings(llm_provider="auto", groq_api_key="g1, g2", groq_fast_model="llama-3.1-8b-instant")
    chain = build_fast_provider(fast_settings, client, main)
    assert isinstance(chain, FallbackProvider)
    assert chain.providers[0].model == "llama-3.1-8b-instant" and chain.providers[0].name == "groq-fast"
    assert chain.providers[1] is main  # falls back to the normal chain


async def test_tavily_results_name_their_website():
    from app import tools as tool_registry
    from .conftest import make_settings

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.tavily.com"
        return httpx.Response(200, json={"answer": "Real Madrid are top.", "results": [
            {"title": "La Liga table", "url": "https://www.bbc.com/sport/football/spanish-la-liga/table", "content": "Real Madrid lead."}]})

    ctx = make_ctx(handler, settings=make_settings(tavily_api_key="tv"))
    result, _ = await tool_registry.execute("web_search", {"query": "la liga table"}, ctx, cache=tool_registry.TTLCache())
    assert result.panel["engine"] == "Tavily"
    assert result.panel["items"][0]["source"] == "bbc.com"
    assert result.data["answer"] == "Real Madrid are top."


async def test_search_falls_back_to_free_sources_when_tavily_fails():
    from app import tools as tool_registry
    from .conftest import make_settings

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "api.tavily.com":
            return httpx.Response(432, json={"detail": "usage limit"})
        if "wikipedia.org" in request.url.host:
            return httpx.Response(200, json={"query": {"search": [{"title": "La Liga", "snippet": "Spain&#039;s top league"}]}})
        return httpx.Response(503)

    ctx = make_ctx(handler, settings=make_settings(tavily_api_key="tv"))
    result, _ = await tool_registry.execute("web_search", {"query": "la liga"}, ctx, cache=tool_registry.TTLCache())
    assert result.panel["engine"].startswith("DuckDuckGo")
    assert result.panel["items"][0]["title"] == "La Liga"
    assert result.panel["items"][0]["snippet"] == "Spain's top league"
