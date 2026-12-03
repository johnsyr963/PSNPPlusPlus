"""
PSNP++ - Sync Sidecar
=====================

PSNP++ sync sidecar — a keyed multi-document store with per-document revision
history.

Stores JSON documents from a closed allowlist behind a shared secret.
**Production serves exactly one: `lists`, one user's PSNP+ game lists.** The
store is written to hold several and still is — see EMPTY_DOCUMENTS for why the
other three were dropped rather than left registered — but nothing should read
this header as saying more than one is served today. Concurrency is handled
optimistically per document: a client sends the revision its edit was based on,
and a mismatch returns 409 with the server's current copy of THAT document so
the client can re-merge.

Every accepted write also appends the new state to a history table, capped at
HISTORY_LIMIT revisions per document and pruned oldest-first inside the same
transaction as the write. That history is what makes cross-device undo possible:
a past revision can be fetched, and restored — as a NEW revision, never by
rewriting what is already recorded.

An absent `document` parameter means `lists`, so a client written against the
original single-document API (which had no such parameter) keeps working
byte-for-byte unchanged against this server.

The SQLite store, schema setup and revision history live in store.py; this file
is the routes and the logging around them.

Bound to loopback only; nginx terminates TLS and proxies /api/psnppp/.
No CORS middleware — the only client is a userscript using GM_xmlhttpRequest,
which is not subject to CORS.

Author:  Trippixn
Website: trippixn.com/psnppp
Server:  discord.gg/syria
"""

from __future__ import annotations

import hmac
import json
import os
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import alarm
import digest
import treelog
from store import (
    DEFAULT_DOCUMENT,
    DOC_VERSION,
    EMPTY_DOCUMENTS,
    HISTORY_LIMIT,
    _commit_revision,
    _connect,
    _current_row,
    _db_path,
    _empty_doc,
    _read_document,
)


# =============================================================================
# Setup
# =============================================================================


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Startup: report the store's state and start the daily digest.

    A lifespan rather than a module-level side effect, so importing the app
    (the tests do) posts nothing and starts no thread; only serving it does.
    """
    _on_startup()
    yield


app = FastAPI(title="PSNP++", docs_url=None, redoc_url=None, lifespan=lifespan)

# =============================================================================
# Shared State
# =============================================================================

# Reads PSNPPP_LOG_WEBHOOK from the environment. Unset means logging is simply
# off — no webhook, no queue, no thread — rather than an error on every event.
TREE_LOG = treelog.TreeLogger()

# The day's tallies for the digest, and when this process started.
COUNTERS = digest.Counters()
STARTED_AT = time.time()

# Several devices failing within the hour: the sidecar or the site, not one browser.
SYNC_ALARM = alarm.FailureAlarm()

# A rejected key is reported once per client and path per this window. A
# scanner probing the API would otherwise turn every attempt into a tree, and
# the log's own bounds would then spend their fault budget on one host.
REJECTION_REPEAT_S = 600.0
_rejections_lock = threading.Lock()
_recent_rejections: dict[tuple[str, str], float] = {}


# =============================================================================
# Auth And Lookups
# =============================================================================


def _sync_key() -> str:
    return os.environ.get("PSNP_SYNC_KEY", "")


def _now_ms() -> int:
    return int(time.time() * 1000)


def _require_key(provided: str | None) -> None:
    """Constant-time secret check. An unset server key locks the API entirely.

    Both sides are encoded to bytes first. `hmac.compare_digest` accepts str
    arguments only when both are ASCII-only, and raises TypeError otherwise —
    and uvicorn decodes request headers as latin-1, so any header byte above
    0x7F produces a str this function cannot compare. Passing that straight to
    compare_digest turned a bad key into an unauthenticated HTTP 500 with a
    traceback instead of a 401. Encoding is not a weakening: the transform is
    applied identically to both operands, compare_digest is still constant-time
    over bytes, and a non-ASCII header can never encode to the same bytes as an
    ASCII key, so it still fails closed.
    """
    expected = _sync_key()
    if not expected or provided is None:
        raise HTTPException(status_code=401, detail="Invalid sync key")
    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Invalid sync key")


def _require_document(document: str) -> str:
    """Reject any key outside the allowlist rather than creating it.

    404, not 422: the parameter names a resource, and an unknown name means
    that resource does not exist — which also keeps it distinguishable from the
    422 an unsupported `doc.version` raises, so a client can tell "I asked for a
    document that isn't there" from "I sent a document this server can't store".
    Callers must run `_require_key` FIRST: with the order reversed, an
    unauthenticated caller could tell an allowed key from a rejected one by
    status code alone and enumerate the store.
    """
    if document not in EMPTY_DOCUMENTS:
        raise HTTPException(status_code=404, detail=f"Unknown document: {document!r}")
    return document


def _store_snapshot() -> dict[str, Any]:
    """Where the store stands: the revision, the revisions held, the bytes on disk.

    The WAL is counted with the database file, because that is where recent
    writes actually are until a checkpoint folds them in.
    """
    revision, _, _ = _read_document(DEFAULT_DOCUMENT)
    conn = _connect()
    try:
        held = conn.execute(
            "SELECT COUNT(*) FROM document_history WHERE doc_key = ?",
            (DEFAULT_DOCUMENT,),
        ).fetchone()[0]
    finally:
        conn.close()
    path = _db_path()
    size = sum(p.stat().st_size for p in (path, Path(f"{path}-wal")) if p.exists())
    return {"revision": revision, "history": held, "db_bytes": size}


DIGEST = digest.DailyDigest(
    log=lambda title, items, emoji: TREE_LOG.log(title, items, emoji),
    snapshot=_store_snapshot,
    counters=COUNTERS,
    started_at=STARTED_AT,
)


def _note_failure(device: str, kind: str) -> None:
    """Feed the alarm; when it fires, one plain 🚨 tree, never a ping. Never raises."""
    try:
        rows = SYNC_ALARM.record(device, kind)
        if rows:
            _log_safely("Syncs Failing: More Than One Device", rows, "🚨")
    except Exception as error:
        print(f"[app] alarm failed: {error!r}", flush=True)


def _log_safely(title: str, items: list[tuple[str, Any]], emoji: str) -> None:
    """Log from a request path without ever letting the logger fail it."""
    try:
        TREE_LOG.log(title, items, emoji)
    except Exception:
        pass


def _on_startup() -> None:
    """The service's own first line, and the digest's clock."""
    try:
        snapshot = _store_snapshot()
        TREE_LOG.log(
            "Service Started",
            [
                ("Revision", snapshot["revision"]),
                ("Revisions Held", snapshot["history"]),
                ("Database", digest.format_bytes(snapshot["db_bytes"])),
                ("Logging", "on" if TREE_LOG.enabled else "off"),
            ],
            "🚀",
        )
    except Exception as error:
        print(f"[app] startup report failed: {error!r}", flush=True)
    if TREE_LOG.enabled:
        DIGEST.start()


# =============================================================================
# Request Logging
# =============================================================================


def _client_tag(request: Request) -> str:
    """A short, stable, non-reversible tag for the caller's address.

    nginx passes the real address as X-Real-IP; direct callers fall back to the
    socket peer. Keyed on the sync key so the tag cannot be reversed from the
    channel, while repeated probes from one host still read as one host.
    """
    address = request.headers.get("x-real-ip") or (request.client.host if request.client else "?")
    secret = _sync_key().encode("utf-8") or b"psnppp"
    return hmac.new(secret, address.encode("utf-8"), "sha256").hexdigest()[:10]


def _log_rejection(request: Request) -> None:
    """One tree per client and path per REJECTION_REPEAT_S; every attempt counted."""
    COUNTERS.bump("rejected")
    tag = _client_tag(request)
    path = request.url.path
    now = time.monotonic()
    with _rejections_lock:
        last = _recent_rejections.get((tag, path))
        if last is not None and now - last < REJECTION_REPEAT_S:
            return
        _recent_rejections[(tag, path)] = now
        # Bounded: forget windows that have closed, so a long-running process
        # does not keep every scanner it ever saw.
        for stale in [key for key, seen in _recent_rejections.items() if now - seen >= REJECTION_REPEAT_S]:
            del _recent_rejections[stale]
    if not _sync_key():
        reason = "the server has no key configured"
    elif request.headers.get("x-sync-key") is None:
        reason = "no key sent"
    else:
        reason = "wrong key"
    _log_safely(
        "Auth Rejected",
        [
            ("Path", path),
            ("Method", request.method),
            ("Client", tag),
            ("Reason", reason),
        ],
        "⚠️",
    )


@app.middleware("http")
async def observe_requests(request: Request, call_next):
    """Log what the handlers cannot see about themselves.

    A rejected key, a 5xx, or an exception that escaped a handler each get a
    tree; the response itself is never changed and the exception is re-raised
    so Starlette still answers 500. Nothing here may fail the request.
    """
    try:
        response = await call_next(request)
    except Exception as error:
        COUNTERS.bump("errors")
        _note_failure(_client_tag(request), "Request Crashed")
        _log_safely(
            "Request Crashed",
            [
                ("Path", request.url.path),
                ("Method", request.method),
                ("Error", type(error).__name__),
                ("Detail", str(error)[:200]),
            ],
            "💥",
        )
        raise
    if response.status_code == 401:
        _log_rejection(request)
    elif response.status_code >= 500:
        COUNTERS.bump("errors")
        _note_failure(_client_tag(request), "Request Failed")
        _log_safely(
            "Request Failed",
            [
                ("Path", request.url.path),
                ("Method", request.method),
                ("Status", response.status_code),
            ],
            "❌",
        )
    return response


def _conflict(document: str, row: tuple[int, int, str] | None) -> JSONResponse:
    """The 409 body: this document's current revision, timestamp and document.

    Shape is unchanged from the single-document API (`revision`, `updatedAt`,
    `doc`) so the already-installed client keeps parsing it; `document` is
    added alongside, which that client ignores.
    """
    return JSONResponse(
        status_code=409,
        content={
            "document": document,
            "revision": row[0] if row else 0,
            "updatedAt": row[1] if row else 0,
            "doc": json.loads(row[2]) if row else _empty_doc(document),
        },
    )


# =============================================================================
# Models
# =============================================================================


class PutState(BaseModel):
    baseRevision: int
    doc: dict[str, Any]


class RestoreState(BaseModel):
    baseRevision: int
    revision: int


class LogTree(BaseModel):
    """One structured event from the browser.

    `items` is a list of [key, value] pairs rather than an object because the
    ORDER of a tree's rows is part of its meaning — the identifying rows come
    first — and JSON object key order is not something to rely on across
    engines.
    """

    title: str
    items: list[list[Any]] = []
    emoji: str = "📦"


def _count_log_event(title: str, emoji: str, items: list[tuple[str, Any]]) -> None:
    """Feed the digest from one browser tree: its fault glyph, and the device that sent it.

    The device row is the label the userscript leads every tree with; only its
    hash is kept (digest.py). Swallows everything, a count must not fail a log post.
    """
    try:
        device = str(dict(items).get("Device", ""))
        if treelog.is_fault(emoji):
            COUNTERS.bump("faults")
            _note_failure(device, title)
        COUNTERS.see_device(device)
    except Exception as error:
        print(f"[app] digest count failed: {error!r}", flush=True)


# =============================================================================
# Routes
# =============================================================================


@app.post("/api/psnppp/log")
def post_log(
    body: LogTree,
    x_sync_key: str | None = Header(default=None),
) -> dict[str, Any]:
    """Accept an event from the browser and stream it to the log webhook.

    Behind the same key as everything else: this posts to a Discord channel, so
    an unauthenticated caller could flood it.

    Always answers 200 with whether logging is on. The browser must never treat
    a logging failure as a sync failure — the events worth logging are the ones
    that happen while something is already going wrong, and turning that into a
    second error would bury the first.
    """
    _require_key(x_sync_key)
    COUNTERS.bump("logs")
    items = [(str(pair[0]), pair[1]) for pair in body.items if len(pair) >= 2]
    _count_log_event(body.title[:200], body.emoji[:8], items)
    TREE_LOG.log(body.title[:200], items, body.emoji[:8] or "📦")
    return {"logged": TREE_LOG.enabled}


@app.get("/api/psnppp/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/psnppp/documents")
def list_documents(x_sync_key: str | None = Header(default=None)) -> dict[str, Any]:
    """The keys this server will accept — so a client need not hard-code them."""
    _require_key(x_sync_key)
    return {"documents": list(EMPTY_DOCUMENTS), "default": DEFAULT_DOCUMENT}


@app.get("/api/psnppp/state")
def get_state(
    document: str = Query(default=DEFAULT_DOCUMENT),
    x_sync_key: str | None = Header(default=None),
) -> dict[str, Any]:
    """The current revision and document for a pull."""
    _require_key(x_sync_key)
    _require_document(document)
    COUNTERS.bump("pulls")
    revision, updated_at, doc = _read_document(document)
    return {
        "document": document,
        "revision": revision,
        "updatedAt": updated_at,
        "doc": doc,
    }


@app.put("/api/psnppp/state")
def put_state(
    payload: PutState,
    document: str = Query(default=DEFAULT_DOCUMENT),
    x_sync_key: str | None = Header(default=None),
) -> Any:
    """Accept a push when its base revision is current, else answer 409 with the current one."""
    _require_key(x_sync_key)
    _require_document(document)

    if payload.doc.get("version") != DOC_VERSION:
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported doc version: {payload.doc.get('version')!r}",
        )

    now = _now_ms()
    conn = _connect()
    try:
        # IMMEDIATE takes the write lock up front, so the read-compare-write
        # below cannot interleave with another writer's transaction.
        conn.execute("BEGIN IMMEDIATE")
        row = _current_row(conn, document)
        current_revision = row[0] if row else 0

        if payload.baseRevision != current_revision:
            conn.rollback()
            COUNTERS.bump("conflicts")
            return _conflict(document, row)

        new_revision = current_revision + 1
        _commit_revision(
            conn,
            document,
            new_revision,
            now,
            json.dumps(payload.doc, separators=(",", ":")),
        )
        conn.commit()
    finally:
        conn.close()

    COUNTERS.bump("pushes")
    return {"document": document, "revision": new_revision, "updatedAt": now}


@app.get("/api/psnppp/state/history")
def get_history(
    document: str = Query(default=DEFAULT_DOCUMENT),
    limit: int = Query(default=HISTORY_LIMIT, ge=1, le=HISTORY_LIMIT),
    x_sync_key: str | None = Header(default=None),
) -> dict[str, Any]:
    """Newest-first index of a document's retained revisions.

    Metadata only — revision, timestamp and stored size in bytes. The documents
    themselves are deliberately NOT included: with HISTORY_LIMIT at 100 and a
    real lists document already measured in tens of kilobytes, returning them
    all would make this response grow with the user's data on every call, for a
    caller that only wants to draw a list of restore points. One revision at a
    time is what /state/history/{revision} is for.

    `size` is measured in bytes, not characters — `length()` on TEXT counts
    characters, so the doc is cast to BLOB to count the bytes actually stored.
    """
    _require_key(x_sync_key)
    _require_document(document)
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT revision, updated_at, length(CAST(doc AS BLOB)) "
            "FROM document_history WHERE doc_key = ? ORDER BY revision DESC LIMIT ?",
            (document, limit),
        ).fetchall()
    finally:
        conn.close()
    return {
        "document": document,
        "limit": limit,
        "revisions": [{"revision": r[0], "updatedAt": r[1], "size": r[2]} for r in rows],
    }


@app.get("/api/psnppp/state/history/{revision}")
def get_history_revision(
    revision: int,
    document: str = Query(default=DEFAULT_DOCUMENT),
    x_sync_key: str | None = Header(default=None),
) -> dict[str, Any]:
    """One retained revision, in full."""
    _require_key(x_sync_key)
    _require_document(document)
    conn = _connect()
    try:
        row = conn.execute(
            "SELECT updated_at, doc FROM document_history WHERE doc_key = ? AND revision = ?",
            (document, revision),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise HTTPException(
            status_code=404,
            detail=f"No revision {revision} retained for document {document!r}",
        )
    return {
        "document": document,
        "revision": revision,
        "updatedAt": row[0],
        "doc": json.loads(row[1]),
    }


@app.post("/api/psnppp/state/restore")
def restore_revision(
    payload: RestoreState,
    document: str = Query(default=DEFAULT_DOCUMENT),
    x_sync_key: str | None = Header(default=None),
) -> Any:
    """Make a past revision current again — as a NEW revision.

    History is append-only: restoring revision 7 over revision 41 produces
    revision 42 whose content is revision 7's, and leaves revisions 7 through 41
    exactly where they were. Undoing an undo is therefore just another restore,
    and nothing a client has already seen can be rewritten underneath it.

    It carries `baseRevision` and answers 409 on a mismatch for the same reason
    PUT does: a restore is a write, and a client that decided to undo while
    another device was mid-push must lose the race and re-read, not silently
    overwrite an edit it never saw.

    The document text is copied verbatim from the history row, so the restored
    current state is byte-identical to the revision it came from — no
    re-serialization, no key reordering.
    """
    _require_key(x_sync_key)
    _require_document(document)

    now = _now_ms()
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = _current_row(conn, document)
        current_revision = row[0] if row else 0

        if payload.baseRevision != current_revision:
            conn.rollback()
            return _conflict(document, row)

        source = conn.execute(
            "SELECT doc FROM document_history WHERE doc_key = ? AND revision = ?",
            (document, payload.revision),
        ).fetchone()
        if source is None:
            conn.rollback()
            raise HTTPException(
                status_code=404,
                detail=(f"No revision {payload.revision} retained for document {document!r}"),
            )

        doc_text = source[0]
        # Re-checked, not assumed. It passed at write time against the
        # DOC_VERSION of the day; if that constant ever moves, an old revision
        # must fail loudly here rather than be installed as the current state.
        if json.loads(doc_text).get("version") != DOC_VERSION:
            conn.rollback()
            raise HTTPException(
                status_code=422,
                detail=(f"Revision {payload.revision} holds an unsupported doc version"),
            )

        new_revision = current_revision + 1
        _commit_revision(conn, document, new_revision, now, doc_text)
        conn.commit()
    finally:
        conn.close()

    # A server-side restore rewrites what every device pulls next. Said so.
    _log_safely(
        "Revision Restored",
        [
            ("Document", document),
            ("From Revision", payload.revision),
            ("New Revision", new_revision),
        ],
        "♻️",
    )
    return {
        "document": document,
        "revision": new_revision,
        "updatedAt": now,
        "restoredFrom": payload.revision,
    }
