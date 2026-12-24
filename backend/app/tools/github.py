"""GitHub's public REST API: a user's repositories and a repository's issues.

Works without a token at 60 requests an hour per IP; set GITHUB_TOKEN for 5,000.
"""
from __future__ import annotations

import asyncio
import re
from collections import Counter
from datetime import date, timedelta
from typing import Any

from .base import Tool, ToolContext, ToolError, ToolResult, TTLCache, clip, dig, get_json, post_json

API = "https://api.github.com"
_NAME = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
_REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$")


def _headers(ctx: ToolContext) -> dict[str, str]:
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    if ctx.settings.github_token:
        headers["Authorization"] = f"Bearer {ctx.settings.github_token}"
    return headers


def _repo_defaults(ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    out = dict(args)
    username = str(out.get("username") or "").strip().lstrip("@")
    out["username"] = username or ctx.prefs.github_username.strip().lstrip("@")
    out["sort"] = "stars" if out.get("sort") == "stars" else "updated"
    return out


async def _user_repos(ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
    username = args.get("username") or ""
    if not username:
        raise ToolError(
"No GitHub username was named and none is saved. Name a user, or add yours in Settings."
        )
    if not _NAME.match(username):
        raise ToolError(f"'{username}' isn't a valid GitHub username.")

    try:
        repos = await get_json(
            ctx,
            f"{API}/users/{username}/repos",
            source="GitHub",
            params={"sort": "updated", "per_page": 50, "type": "owner"},
            headers=_headers(ctx),
        )
    except ToolError as error:
        if error.status == 404:
            raise ToolError(f"GitHub has no user called '{username}'.", status=404) from error
        raise
    if not isinstance(repos, list):
        raise ToolError("GitHub sent a reply that couldn't be read.")

    items = [
        {
            "name": repo.get("name"),
            "full_name": repo.get("full_name"),
            "description": clip(repo.get("description"), 160),
            "language": repo.get("language") or "",
            "stars": int(repo.get("stargazers_count") or 0),
            "forks": int(repo.get("forks_count") or 0),
            "open_issues": int(repo.get("open_issues_count") or 0),
            "updated_at": repo.get("pushed_at") or repo.get("updated_at"),
            "url": repo.get("html_url"),
            "is_fork": bool(repo.get("fork")),
            "archived": bool(repo.get("archived")),
        }
        for repo in repos
        if isinstance(repo, dict)
    ]
    if args.get("sort") == "stars":
        items.sort(key=lambda r: r["stars"], reverse=True)
    items = items[:20]

    if items:
        top = items[0]
        ordering = "most starred" if args.get("sort") == "stars" else "most recently updated"
        summary = (
            f"{username} has {len(items)}{'+' if len(repos) >= 50 else ''} public repositories. "
            f"The {ordering} is {top['name']}"
            + (f", written in {top['language']}" if top["language"] else "")
            + f", with {top['stars']} stars."
        )
    else:
        summary = f"{username} has no public repositories."

    return ToolResult(
        data={
            "username": username,
            "count": len(items),
            "repositories": [
                {k: r[k] for k in ("full_name", "description", "language", "stars", "open_issues", "updated_at")}
                for r in items[:10]
            ],
            "summary": summary,
        },
        summary=summary,
        source="GitHub",
        source_url=f"https://github.com/{username}",
        panel={
            "type": "github",
            "kind": "repos",
            "title": f"{username}'s repositories",
            "username": username,
            "items": items,
        },
    )


def _issue_defaults(ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    out = dict(args)
    repo = str(out.get("repo") or "").strip().removeprefix("https://github.com/").strip("/")
    # "my-repo" on its own means the saved user's repository.
    if repo and "/" not in repo and ctx.prefs.github_username:
        repo = f"{ctx.prefs.github_username.strip().lstrip('@')}/{repo}"
    out["repo"] = repo
    out["state"] = out.get("state") if out.get("state") in ("open", "closed", "all") else "open"
    return out


async def _repo_issues(ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
    repo = args.get("repo") or ""
    if not _REPO.match(repo):
        raise ToolError("A repository is needed in the form 'owner/name', for example 'fastapi/fastapi'.")
    state = args.get("state", "open")

    try:
        issues = await get_json(
            ctx,
            f"{API}/repos/{repo}/issues",
            source="GitHub",
            params={"state": state, "per_page": 40, "sort": "updated"},
            headers=_headers(ctx),
        )
    except ToolError as error:
        if error.status == 404:
            raise ToolError(f"GitHub has no public repository called '{repo}'.", status=404) from error
        raise
    if not isinstance(issues, list):
        raise ToolError("GitHub sent a reply that couldn't be read.")

    items = [
        {
            "number": issue.get("number"),
            "title": clip(issue.get("title"), 140),
            "state": issue.get("state"),
            "author": (issue.get("user") or {}).get("login") or "",
            "labels": [label.get("name") for label in issue.get("labels") or [] if isinstance(label, dict)][:4],
            "comments": int(issue.get("comments") or 0),
            "updated_at": issue.get("updated_at"),
            "url": issue.get("html_url"),
        }
        for issue in issues
        # This endpoint also returns pull requests; they carry a pull_request key.
        if isinstance(issue, dict) and "pull_request" not in issue
    ][:20]

    label = "" if state == "all" else f"{state} "
    if items:
        summary = (
            f"{repo} has {len(items)}{'+' if len(items) >= 20 else ''} {label}issues listed. "
            f"The most recently updated is number {items[0]['number']}: {items[0]['title']}."
        )
    else:
        summary = f"{repo} has no {label}issues."

    return ToolResult(
        data={
            "repo": repo,
            "state": state,
            "count": len(items),
            "issues": [
                {k: i[k] for k in ("number", "title", "labels", "comments", "updated_at")} for i in items[:10]
            ],
            "summary": summary,
        },
        summary=summary,
        source="GitHub",
        source_url=f"https://github.com/{repo}/issues",
        panel={
            "type": "github",
            "kind": "issues",
            "title": f"Issues in {repo}",
            "repo": repo,
            "state": state,
            "items": items,
        },
    )


# ---- a year of activity, for the GitHub page's skyline -------------------------

_CALENDAR_QUERY = """query($login: String!) { user(login: $login) { contributionsCollection { contributionCalendar {
  weeks { contributionDays { date contributionCount } } } } } }"""
_SEARCH_PAGES = 3  # 100 commits each; without a token GitHub allows 10 searches a minute
_ACTIVITY = TTLCache(max_entries=64)
_ACTIVITY_TTL = 1800.0


async def _calendar_from_profile(ctx: ToolContext, username: str) -> dict[str, int]:
    """The profile's own contribution calendar. GitHub only gives it to callers with a token."""
    reply = await post_json(
        ctx, f"{API}/graphql", source="GitHub", headers=_headers(ctx),
        body={"query": _CALENDAR_QUERY, "variables": {"login": username}},
    )
    weeks = dig(reply, "data", "user", "contributionsCollection", "contributionCalendar", "weeks")
    if not isinstance(weeks, list):
        raise ToolError("GitHub sent a reply that couldn't be read.")
    return {
        day["date"]: int(day["contributionCount"])
        for week in weeks for day in week.get("contributionDays") or [] if day.get("contributionCount")
    }


async def _calendar_from_commits(ctx: ToolContext, username: str, since: date) -> tuple[dict[str, int], bool]:
    """Count a person's public commits by day. Returns the counts and whether they cover the whole period."""

    async def page(number: int) -> dict[str, Any]:
        reply = await get_json(
            ctx, f"{API}/search/commits", source="GitHub", headers=_headers(ctx),
            params={
                "q": f"author:{username} author-date:>={since.isoformat()}", "sort": "author-date",
                "order": "desc", "per_page": 100, "page": number,
            },
        )
        return reply if isinstance(reply, dict) else {}

    first = await page(1)
    total = int(first.get("total_count") or 0)
    wanted = range(2, min(_SEARCH_PAGES, -(-total // 100)) + 1)
    rest = await asyncio.gather(*(page(n) for n in wanted), return_exceptions=True)
    found = list(first.get("items") or [])
    for reply in rest:
        if isinstance(reply, dict):
            found += reply.get("items") or []
    days = Counter(str(dig(item, "commit", "author", "date", default=""))[:10] for item in found)
    days.pop("", None)
    return dict(days), len(found) >= total


async def commit_calendar(ctx: ToolContext, username: str, today: date | None = None) -> dict[str, Any]:
    """How much someone did on GitHub on each day of the past year."""
    username = username.strip().lstrip("@")
    if not _NAME.match(username):
        raise ToolError(f"'{username}' isn't a valid GitHub username.")
    key = username.lower()
    if (hit := _ACTIVITY.get(key)) is not None:
        return hit

    since = (today or date.today()) - timedelta(days=364)
    unit, complete = "contributions", True
    days: dict[str, int] | None = None
    if ctx.settings.github_token:
        try:
            days = await _calendar_from_profile(ctx, username)
        except ToolError:
            days = None  # fall back to counting commits
    if days is None:
        unit = "commits"
        try:
            days, complete = await _calendar_from_commits(ctx, username, since)
        except ToolError as error:
            if error.status == 422:  # search answers this for a name it doesn't know
                raise ToolError(f"GitHub has no user called '{username}'.", status=404) from error
            if (old := _ACTIVITY.get(key, allow_stale=True)) is not None:
                return old
            raise

    result = {
        "username": username,
        "unit": unit,
        "total": sum(days.values()),
        # Someone very active has more commits than were fetched; the count then starts later.
        "since": since.isoformat() if complete or not days else min(days),
        "days": dict(sorted(days.items())),
    }
    _ACTIVITY.set(key, result, _ACTIVITY_TTL)
    return result


TOOLS = [
    Tool(
        name="github_user_repos",
        description=(
            "List a GitHub user's public repositories with stars, language and last update. "
            "Omit username to use the user's own saved GitHub username."
        ),
        parameters={
            "type": "object",
            "properties": {
                "username": {"type": "string", "description": "GitHub username, e.g. 'torvalds'."},
                "sort": {
                    "type": "string",
                    "enum": ["updated", "stars"],
                    "description": "Order by most recently updated (default) or most stars.",
                },
            },
        },
        handler=_user_repos,
        ttl_seconds=180,
        defaults=_repo_defaults,
        status_label="Looking at GitHub",
    ),
    Tool(
        name="github_repo_issues",
        description="List issues in a public GitHub repository, most recently updated first.",
        parameters={
            "type": "object",
            "properties": {
                "repo": {
                    "type": "string",
                    "description": "Repository as 'owner/name', e.g. 'fastapi/fastapi'.",
                },
                "state": {
                    "type": "string",
                    "enum": ["open", "closed", "all"],
                    "description": "Which issues to list. Defaults to open.",
                },
            },
            "required": ["repo"],
        },
        handler=_repo_issues,
        ttl_seconds=180,
        defaults=_issue_defaults,
        status_label="Looking at GitHub",
    ),
]
