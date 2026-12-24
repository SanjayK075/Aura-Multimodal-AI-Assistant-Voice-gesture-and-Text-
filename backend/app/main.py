"""The HTTP API. Run with:  uvicorn app.main:app --reload

Routes
  GET    /api/health               liveness check (also used to wake a sleeping free host)
  GET    /api/config               which model is active, which tools exist
  POST   /api/chat                 ask a question; the reply streams back as server-sent events
  GET    /api/conversations        this browser's past conversations
  GET    /api/conversations/{id}   one conversation with its messages and panels
  DELETE /api/conversations/{id}   delete one
  DELETE /api/conversations        delete everything stored for this browser
  GET    /api/activity             log of every tool call the agent made
  GET    /api/runs, /api/runs/{id} traces of planned multi-step runs
  POST   /api/runs/{id}/confirm    approve or refuse an action the agent is waiting on
  GET    /api/memories (+ POST, DELETE)   what Aura remembers about this browser
  GET    /api/tools/{name}         run one read-only tool directly (powers the feature pages)
  GET    /api/github/activity      a year of someone's commits by day (the GitHub page's skyline)
"""
from __future__ import annotations

import json
import logging
import re
import time
import uuid
import asyncio
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Callable

import httpx
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy.exc import InterfaceError, OperationalError, SQLAlchemyError, TimeoutError as PoolTimeout
from starlette.concurrency import run_in_threadpool

from . import __version__, offline
from . import tools as tool_registry
from .agent import build_system_prompt, run_agent
from .agent.confirm import Confirmations
from .agent.loop import AgentEvent
from .agent.planner import PlanningError, run_planned
from .agent.routing import is_quick, needs_plan, select_tools
from .config import Settings, get_settings
from .db import Database
from .llm import build_fast_provider, build_provider
from .llm.base import ChatMessage, LLMError, LLMProvider
from .llm.demo import DemoProvider, route as keyword_route
from .ratelimit import RateLimiter
from .schemas import ChatRequest, ConfirmRequest, MemoryIn
from .tools.geo import geocode
from .tools.github import commit_calendar
from .tools.base import ToolContext, ToolError, UserPrefs

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
# httpx logs full request URLs at INFO, and some of those carry an API key.
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("aura")
_CLIENT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def sse(event: str, data: dict[str, Any]) -> str:
    """Format one server-sent event."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


def history_to_messages(rows: list[dict[str, Any]]) -> list[ChatMessage]:
    """Turn stored messages into model context.

    Past tool calls are replayed as a short note, not as real tool messages:
    it is far fewer tokens, and it works no matter which provider wrote them.
    """
    messages: list[ChatMessage] = []
    for row in rows:
        text = row["content"]
        if row["role"] == "assistant":
            notes = [
                f"{t['name']}({json.dumps(t.get('args') or {}, ensure_ascii=False)}) -> {t.get('summary', '')}"
                for t in (row.get("meta") or {}).get("tools") or []
            ]
            if notes:
                text += "\n(Context, not shown to the user. Tools used: " + "; ".join(notes) + ")"
        if text:
            messages.append(ChatMessage(role=row["role"], text=text))
    return messages


def history_rows_tools(rows: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Tools used by earlier answers, so a follow-up keeps the same tool group."""
    return [(row.get("meta") or {}).get("tools") or [] for row in rows[-4:] if row["role"] == "assistant"]


class Storage:
    """Database calls that chat can live without.

    History and memories are nice to have; the answer is the point. When the
    database is asleep or unreachable these return a default instead of failing,
    and for half a minute after a failure they don't even try, so each message
    doesn't sit through the same connection timeout again.
    """

    PAUSE_SECONDS = 30.0

    def __init__(self) -> None:
        self._down_until = 0.0

    async def attempt(self, default: Any, call: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        if time.monotonic() < self._down_until:
            return default
        try:
            return await run_in_threadpool(call, *args, **kwargs)
        except SQLAlchemyError as error:
            log.warning("database unavailable (%s): %s", getattr(call, "__name__", "query"), str(error).splitlines()[0])
            if isinstance(error, (OperationalError, InterfaceError, PoolTimeout)):  # no connection, rather than one bad query
                self._down_until = time.monotonic() + self.PAUSE_SECONDS
            return default


class Writer:
    """Saves things in order in the background, so the reply never waits for the database."""

    def __init__(self, storage: Storage) -> None:
        self._storage = storage
        self._last: asyncio.Task[Any] | None = None

    def add(self, call: Callable[..., Any], *args: Any, **kwargs: Any) -> asyncio.Task[Any]:
        previous = self._last

        async def write() -> Any:
            if previous is not None:
                await previous
            return await self._storage.attempt(None, call, *args, **kwargs)

        self._last = asyncio.create_task(write())
        return self._last

    async def finish(self) -> None:
        if self._last is not None:
            await asyncio.shield(self._last)


async def _warm_database(storage: Storage, db: Database) -> None:
    """Wake a sleeping hosted database and create its tables while the first page loads."""
    await storage.attempt(None, db.prepare)


def create_app(
    settings: Settings | None = None,
    provider: LLMProvider | None = None,
    data_client: httpx.AsyncClient | None = None,
    database: Database | None = None,
) -> FastAPI:
    """Build the app. The optional arguments let tests swap in fakes."""
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        owned: list[httpx.AsyncClient] = []

        http = data_client
        if http is None:
            http = httpx.AsyncClient(
                timeout=settings.http_timeout_seconds,
                headers={"User-Agent": settings.user_agent},
                follow_redirects=True,
                transport=offline.transport() if settings.offline_sample_data else None,
            )
            owned.append(http)

        llm = provider
        fast_llm: LLMProvider | None = None
        if llm is None:
            llm_client = httpx.AsyncClient(
                timeout=httpx.Timeout(settings.llm_timeout_seconds, connect=10.0)
            )
            owned.append(llm_client)
            llm = build_provider(settings, llm_client)
            fast_llm = build_fast_provider(settings, llm_client, llm)

        app.state.settings = settings
        app.state.http = http
        app.state.provider = llm
        app.state.fast_provider = fast_llm
        app.state.db = database or Database(settings.sqlalchemy_url)
        app.state.chat_limiter = RateLimiter(settings.rate_limit_per_minute)
        app.state.confirmations = Confirmations(settings.confirm_timeout_seconds)
        app.state.storage = Storage()
        app.state.pending = {}
        warming = asyncio.create_task(_warm_database(app.state.storage, app.state.db))
        log.info("LLM provider: %s (%s)", llm.name, llm.model)
        if fast_llm is not None:
            log.info("Fast model for quick questions: %s", settings.groq_fast_model)
        try:
            yield
        finally:
            warming.cancel()
            if app.state.pending:  # let messages still being saved reach the database
                await asyncio.wait(list(app.state.pending.values()), timeout=8)
            for client in owned:
                await client.aclose()
            if database is None:
                app.state.db.close()

    app = FastAPI(title="Aura API", version=__version__, lifespan=lifespan)

    origins = settings.cors_origin_list
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"] if "*" in origins else origins,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-Client-Id"],
        max_age=7200,  # let browsers skip the extra permission check before every request
    )

    # ---- helpers ----------------------------------------------------------

    def client_id(request: Request) -> str:
        """Identify the browser. There are no accounts: the frontend generates a
        random id once and sends it with every request."""
        supplied = request.headers.get("x-client-id", "")
        if _CLIENT_ID.match(supplied):
            return supplied
        host = request.client.host if request.client else "unknown"
        return f"ip-{host}"[:64]

    def tool_context(request: Request, prefs: UserPrefs | None = None) -> ToolContext:
        return ToolContext(
            http=request.app.state.http,
            settings=settings,
            prefs=prefs or UserPrefs(),
            client_id=client_id(request),
            db=request.app.state.db,
        )

    # ---- routes -----------------------------------------------------------

    @app.get("/")
    async def root() -> dict[str, str]:
        return {"name": "Aura API", "version": __version__, "docs": "/docs", "health": "/api/health"}

    @app.api_route("/api/health", methods=["GET", "HEAD"])
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/config")
    async def config(request: Request) -> dict[str, Any]:
        llm: LLMProvider = request.app.state.provider
        return {
            "version": __version__,
            "provider": llm.name,
            "model": llm.model,
            "demo": llm.name == "demo",
            "sample_data": settings.offline_sample_data,
            "max_message_chars": settings.max_message_chars,
            "tools": [
                {"name": t.name, "description": t.description, "read_only": not t.side_effects}
                for t in tool_registry.ALL_TOOLS
            ],
        }

    @app.post("/api/chat")
    async def chat(body: ChatRequest, request: Request) -> StreamingResponse:
        cid = client_id(request)
        if len(body.message) > settings.max_message_chars:
            raise HTTPException(
                413, f"That message is too long. The limit is {settings.max_message_chars} characters."
            )
        wait = request.app.state.chat_limiter.check(cid)
        if wait:
            raise HTTPException(
                429,
                f"Too many requests. Try again in {int(wait) + 1} seconds.",
                headers={"Retry-After": str(int(wait) + 1)},
            )

        db: Database = request.app.state.db
        llm: LLMProvider = request.app.state.provider
        prefs = UserPrefs(**body.prefs.model_dump())
        ctx = tool_context(request, prefs)

        storage: Storage = request.app.state.storage
        pending: dict[str, asyncio.Task[Any]] = request.app.state.pending
        if body.conversation_id in pending:  # the previous answer is still being saved
            await asyncio.wait([pending[body.conversation_id]], timeout=5)

        async def load_conversation() -> tuple[str, list[dict[str, Any]]]:
            found = await storage.attempt(None, db.ensure_conversation, cid, body.conversation_id, body.message[:80])
            if found is None:
                return body.conversation_id or str(uuid.uuid4()), []
            return found, await storage.attempt([], db.recent_messages, found, settings.history_messages)

        memory_rows, (conversation_id, rows) = await asyncio.gather(
            storage.attempt([], db.list_memories, cid, "", 15), load_conversation()
        )
        memories = [m["text"] for m in memory_rows]
        history = history_to_messages(rows)
        writer = Writer(storage)
        writer.add(db.add_message, conversation_id, "user", body.message)

        run_id = uuid.uuid4().hex
        confirmations: Confirmations = request.app.state.confirmations
        system = build_system_prompt(prefs, memories=memories)
        previous = [t["name"] for row in history_rows_tools(rows) for t in row]
        specs = select_tools(body.message, previous)
        planned = body.mode == "plan" or (body.mode == "auto" and needs_plan(body.message))
        # Short one-step questions go to the fast model when one is configured.
        fast: LLMProvider | None = getattr(request.app.state, "fast_provider", None)
        if fast is not None and not planned and is_quick(body.message):
            llm = fast

        async def with_model() -> AsyncIterator[Any]:
            """Planner for multi-part requests, the plain loop for everything else."""
            if planned:
                try:
                    async for event in run_planned(
                        provider=llm, system=system, history=history, user_text=body.message, ctx=ctx,
                        run_id=run_id, confirmations=confirmations,
                        specs=tool_registry.specs(),
                        memories=memories,
                    ):
                        yield event
                    return
                except PlanningError as error:
                    log.info("planner declined (%s); using the plain loop", error)
                except LLMError as error:
                    if error.kind in ("rate_limit", "auth", "blocked"):
                        raise  # the plain loop would hit the same wall
                    log.info("planning failed (%s); using the plain loop", error)
            async for event in run_agent(
                provider=llm, system=system, history=history, user_text=body.message, ctx=ctx,
                tool_specs=specs, max_steps=settings.max_agent_steps,
                confirmations=confirmations, run_id=run_id,
            ):
                yield event

        async def events() -> AsyncIterator[Any]:
            """The normal answer or, when no model can be reached, the live data without one."""
            shown = False
            try:
                async for event in with_model():
                    shown = shown or event.type != "status"
                    yield event
                return
            except LLMError as error:
                if shown or error.kind == "blocked" or keyword_route(body.message, {}) is None:
                    raise
                log.warning("no model available (%s); answering with the keyword router", error)
                reason = "have hit their free limit" if error.kind == "rate_limit" else "can't be reached right now"
            note = f" (The AI models {reason}, so this is the live data on its own.)"
            async for event in run_agent(
                provider=DemoProvider(word_delay=0), system="", history=[], user_text=body.message, ctx=ctx,
                tool_specs=tool_registry.specs(), max_steps=1, confirmations=confirmations, run_id=run_id,
            ):
                if event.type == "done":
                    yield AgentEvent("delta", {"text": note})
                    event.data["text"] += note
                yield event

        async def stream() -> AsyncIterator[str]:
            yield sse("meta", {"conversation_id": conversation_id, "provider": llm.name, "model": llm.model, "run_id": run_id})
            panels: list[dict[str, Any]] = []
            run_state: dict[str, Any] = {"id": run_id, "conversation_id": conversation_id, "task": body.message,
                                         "status": "running", "plan": {}, "steps": [], "answer": "", "meta": {}}
            try:
                async for event in events():
                    data = event.data
                    if event.type == "plan":
                        run_state["plan"] = {k: v for k, v in data.items() if k != "run_id"}
                        writer.add(db.save_run, cid, dict(run_state))
                    elif event.type == "step":
                        by_id = {x["id"]: x for x in run_state["steps"]}
                        by_id[data["id"]] = data
                        run_state["steps"] = list(by_id.values())
                    if event.type == "tool":
                        if data.get("panel"):
                            panels.append(
                                {
                                    **data["panel"],
                                    "source": data.get("source"),
                                    "source_url": data.get("source_url"),
                                }
                            )
                        writer.add(
                            db.log_tool_call,
                            client_id=cid,
                            conversation_id=conversation_id,
                            name=data["name"],
                            args=data.get("args") or {},
                            ok=bool(data.get("ok")),
                            summary=data.get("summary") or "",
                            source=data.get("source") or "",
                            duration_ms=int(data.get("duration_ms") or 0),
                            cached=bool(data.get("cached")),
                        )
                    elif event.type == "done":
                        message_id = await writer.add(
                            db.add_message,
                            conversation_id,
                            "assistant",
                            data["text"],
                            panels,
                            {
                                "provider": data["provider"],
                                "model": data["model"],
                                "latency_ms": data["latency_ms"],
                                "steps": data["steps"] if isinstance(data["steps"], int) else len(data["steps"]),
                                "usage": data["usage"],
                                "followups": data["followups"],
                                "tools": [
                                    {"name": t["name"], "args": t["args"], "summary": t["summary"]}
                                    for t in data["tools"]
                                ],
                            },
                        )
                        data = {**data, "message_id": message_id, "conversation_id": conversation_id}
                        if data.get("mode") == "plan":
                            run_state.update(status="done", answer=data["text"], steps=data["trace"]["steps"],
                                             meta={"latency_ms": data["latency_ms"], "timings": data["timings"],
                                                   "usage": data["usage"], "provider": data["provider"]})
                            writer.add(db.save_run, cid, dict(run_state))
                    yield sse(event.type, data)
                await writer.finish()
            except asyncio.CancelledError:
                confirmations.cancel_run(run_id)
                raise
            except LLMError as error:
                log.warning("LLM error (%s): %s", error.kind, error.message)
                yield sse(
                    "error",
                    {"message": error.message, "kind": error.kind, "retry_after": error.retry_after},
                )
                if run_state["plan"]:
                    run_state["status"] = "error"
                    writer.add(db.save_run, cid, dict(run_state))
            except Exception:  # never leave the client hanging on an open stream
                log.exception("chat stream failed")
                yield sse(
                    "error",
                    {"message": "Something went wrong on the server. Try again.", "kind": "server"},
                )
            finally:
                # Keep saving even if the browser has gone; the next message waits for it.
                saving = asyncio.ensure_future(writer.finish())
                pending[conversation_id] = saving
                saving.add_done_callback(
                    lambda task: pending.pop(conversation_id, None) if pending.get(conversation_id) is task else None
                )

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/conversations")
    async def list_conversations(request: Request) -> dict[str, Any]:
        db: Database = request.app.state.db
        return {"conversations": await run_in_threadpool(db.list_conversations, client_id(request))}

    @app.get("/api/conversations/{conversation_id}")
    async def get_conversation(conversation_id: str, request: Request) -> dict[str, Any]:
        db: Database = request.app.state.db
        found = await run_in_threadpool(db.get_conversation, client_id(request), conversation_id)
        if found is None:
            raise HTTPException(404, "That conversation doesn't exist.")
        return found

    @app.delete("/api/conversations/{conversation_id}")
    async def delete_conversation(conversation_id: str, request: Request) -> dict[str, bool]:
        db: Database = request.app.state.db
        deleted = await run_in_threadpool(db.delete_conversation, client_id(request), conversation_id)
        if not deleted:
            raise HTTPException(404, "That conversation doesn't exist.")
        return {"deleted": True}

    @app.delete("/api/conversations")
    async def clear_conversations(request: Request) -> dict[str, int]:
        db: Database = request.app.state.db
        return {"deleted": await run_in_threadpool(db.clear_client, client_id(request))}

    @app.get("/api/activity")
    async def activity(request: Request, limit: int = 100) -> dict[str, Any]:
        db: Database = request.app.state.db
        limit = max(1, min(500, limit))
        return {"activity": await run_in_threadpool(db.activity, client_id(request), limit)}

    # ---- runs, confirmations, memory, tools ---------------------------

    @app.post("/api/runs/{run_id}/confirm")
    async def confirm(run_id: str, body: ConfirmRequest, request: Request) -> dict[str, bool]:
        ok = request.app.state.confirmations.resolve(run_id, body.step_id, body.approved)
        if not ok:
            raise HTTPException(404, "Nothing is waiting for that answer any more.")
        return {"ok": True}

    @app.get("/api/runs")
    async def runs(request: Request, limit: int = 30) -> dict[str, Any]:
        db: Database = request.app.state.db
        return {"runs": await run_in_threadpool(db.list_runs, client_id(request), max(1, min(100, limit)))}

    @app.get("/api/runs/{run_id}")
    async def run_detail(run_id: str, request: Request) -> dict[str, Any]:
        db: Database = request.app.state.db
        found = await run_in_threadpool(db.get_run, client_id(request), run_id)
        if found is None:
            raise HTTPException(404, "That run doesn't exist.")
        return found

    @app.get("/api/memories")
    async def memories_list(request: Request) -> dict[str, Any]:
        db: Database = request.app.state.db
        return {"memories": await run_in_threadpool(db.list_memories, client_id(request), "", 100)}

    @app.post("/api/memories")
    async def memories_add(body: MemoryIn, request: Request) -> dict[str, Any]:
        db: Database = request.app.state.db
        return await run_in_threadpool(db.add_memory, client_id(request), body.text)

    @app.delete("/api/memories/{memory_id}")
    async def memories_delete(memory_id: int, request: Request) -> dict[str, bool]:
        db: Database = request.app.state.db
        if not await run_in_threadpool(db.delete_memory, client_id(request), memory_id):
            raise HTTPException(404, "That memory doesn't exist.")
        return {"deleted": True}

    @app.delete("/api/memories")
    async def memories_clear(request: Request) -> dict[str, int]:
        db: Database = request.app.state.db
        return {"deleted": await run_in_threadpool(db.clear_memories, client_id(request))}

    @app.get("/api/tools/{name}")
    async def run_tool(name: str, request: Request) -> JSONResponse:
        """Run one read-only tool with query-string arguments. The feature pages
        use this so they can show data without going through the model."""
        tool = tool_registry.REGISTRY.get(name)
        if tool is None or tool.side_effects:
            raise HTTPException(404, "There is no such read-only tool.")
        args = dict(request.query_params)
        prefs = UserPrefs(
            default_city=args.pop("default_city", ""), github_username=args.pop("github_username", ""),
            news_region=args.pop("news_region", "IN"), units=args.pop("units", "metric"),
            timezone=args.pop("timezone", "UTC"),
        )
        try:
            result, used = await tool_registry.execute(name, args, tool_context(request, prefs))
        except ToolError as error:
            raise HTTPException(502 if error.status else 400, error.message) from error
        return JSONResponse({
            "name": name, "args": used, "summary": result.summary, "source": result.source,
            "source_url": result.source_url, "cached": result.cached, "panel": result.panel,
        })

    @app.get("/api/geocode")
    async def geocode_place(request: Request, q: str = Query(min_length=1, max_length=80)) -> dict[str, Any]:
        try:
            return await geocode(tool_context(request), q)
        except ToolError as error:
            raise HTTPException(404, error.message) from error

    @app.get("/api/github/activity")
    async def github_activity(request: Request, username: str = Query(min_length=1, max_length=40)) -> dict[str, Any]:
        try:
            return await commit_calendar(tool_context(request), username)
        except ToolError as error:
            raise HTTPException(502 if error.status else 400, error.message) from error

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        # One error shape for the frontend: {"message": "..."}
        return JSONResponse(
            {"message": str(exc.detail)}, status_code=exc.status_code, headers=exc.headers
        )

    @app.exception_handler(SQLAlchemyError)
    async def database_error(request: Request, exc: SQLAlchemyError) -> JSONResponse:
        log.warning("database unavailable: %s", str(exc).splitlines()[0])
        return JSONResponse(
            {"message": "Your history and notes can't be reached right now. Try again in a minute."}, status_code=503
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse({"message": "The request wasn't in the expected format."}, status_code=422)

    return app


app = create_app()
