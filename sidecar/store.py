"""
PSNP++ - Sync Store
===================

The SQLite store behind the sync routes: the document allowlist, the schema and
its cold-start setup, the legacy single-row migration, and the revision history
that every accepted write appends to and prunes.

Everything here is plain functions over a connection; the HTTP layer (app.py)
decides what a result means for a client. Kept apart so the routes read as
routes and the storage rules read as storage rules.

Author:  Trippixn
Website: trippixn.com/psnppp
Server:  discord.gg/syria
"""

from __future__ import annotations

import copy
import json
import os
import sqlite3
import threading
from pathlib import Path
from typing import Any

# =============================================================================
# Constants
# =============================================================================

DOC_VERSION = 1
DB_BUSY_TIMEOUT_SECONDS = 10.0

# Revisions retained per document. Pruned oldest-first in the same transaction
# as the write that pushes the count over the line, so the table cannot grow
# without bound no matter how long the service runs.
HISTORY_LIMIT = 100

# The single-row `state` table this store replaced kept its only row at id = 1.
# Read once, at startup, by the legacy migration; nothing else uses it.
LEGACY_DOC_ID = 1

DEFAULT_DOCUMENT = "lists"

# The document allowlist, and the empty state each key starts from.
#
# These are ONE constant on purpose: a document key is only meaningful if the
# server knows what "empty" looks like for it, so adding a document is a single
# edit here rather than a change in two places that can drift apart.
#
# The boundary is deliberately a closed allowlist rather than "create on first
# write". This store holds exactly one person's data and has exactly one client;
# there is no tenancy model and no quota. If an arbitrary key created a document,
# then a typo in a client build ("setting", "lists ") would silently open a
# second, empty document, the client would sync happily against it, and the real
# document would sit untouched while the user watched an empty list — the same
# silent-divergence failure this project has already been bitten by. A 404 is
# noisy, immediate, and cannot lose data. The cost is that adding a document
# means shipping a server change first; that is the intended trade.
# One document, deliberately.
#
# There were four: settings, progress and compare went with the features that
# wrote them (7262490, 59841a8 — "strip PSNP++ back to list sync"), but this map
# was never updated, so the API kept advertising and accepting three documents
# no client had touched since 2026-08-08.
#
# That is not merely untidy. Their stored data was 94% of the database, and a
# frozen document that the server still accepts is a loaded gun: re-add progress
# sync one day and the first thing a device pulls down is a two-day-old snapshot,
# written over whatever it has now. Removing them from the allowlist is what
# makes a request for one a 404 rather than a plausible-looking empty document.
#
# Purged from the live database on 2026-08-10, after a verified backup:
# 2,539,520 -> 143,360 bytes.
EMPTY_DOCUMENTS: dict[str, dict[str, Any]] = {
    "lists": {"version": DOC_VERSION, "lists": {}},
}


# Guards one-time cold-start setup per database file (see _ensure_ready).
# Keyed by path rather than initialized once at import time, so it stays
# correct when tests monkeypatch PSNP_SYNC_DB to a new tmp_path per test.
_schema_lock = threading.Lock()
_schema_ready_paths: set[str] = set()


# =============================================================================
# Schema And Migration
# =============================================================================

def _db_path() -> Path:
    return Path(os.environ.get("PSNP_SYNC_DB", str(Path(__file__).parent / "state.db")))


def _migrate_legacy_state(conn: sqlite3.Connection) -> None:
    """Fold a pre-existing single-row `state` table into the keyed store.

    The original schema was one table, `state`, holding exactly one row (id = 1)
    with the user's lists. That row is live production data — the real
    game lists — so this copies it into `documents` under the key `lists` with
    its `revision`, `updated_at` and `doc` text carried across verbatim: the doc
    is moved as the stored TEXT, never re-serialized, so it survives byte for
    byte. History is seeded with that same revision, so the first entry in the
    document's history is the state it was already in.

    Idempotent by construction. Both inserts are ON CONFLICT DO NOTHING, so a
    second startup (or a hundredth) finds `lists` already present and writes
    nothing — including the case where the service has since advanced past the
    migrated revision, which must NOT be rolled back to the legacy row.

    The legacy table is deliberately NOT dropped. It costs one stale copy of a
    small document and it is the only in-database record of the pre-migration
    state; the deploy runbook still requires a file backup first, but a table
    that is never read again is cheap insurance and drops in one statement
    whenever it is no longer wanted.
    """
    present = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'state'"
    ).fetchone()
    if present is None:
        return

    # IMMEDIATE for the same reason the write path uses it: this is a
    # read-then-conditionally-write, and taking the write lock up front means a
    # concurrent writer cannot land between the SELECT and the INSERTs. The
    # process-level _schema_lock already serializes this within one process;
    # this makes it correct across processes too.
    conn.execute("BEGIN IMMEDIATE")
    try:
        legacy = conn.execute(
            "SELECT revision, updated_at, doc FROM state WHERE id = ?",
            (LEGACY_DOC_ID,),
        ).fetchone()
        if legacy is not None:
            revision, updated_at, doc_text = legacy
            conn.execute(
                "INSERT INTO documents (doc_key, revision, updated_at, doc) "
                "VALUES (?, ?, ?, ?) ON CONFLICT(doc_key) DO NOTHING",
                (DEFAULT_DOCUMENT, revision, updated_at, doc_text),
            )
            conn.execute(
                "INSERT INTO document_history (doc_key, revision, updated_at, doc) "
                "VALUES (?, ?, ?, ?) ON CONFLICT(doc_key, revision) DO NOTHING",
                (DEFAULT_DOCUMENT, revision, updated_at, doc_text),
            )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def _ensure_ready(conn: sqlite3.Connection, db_path: str) -> None:
    """Bring a database file to a ready state, exactly once per path.

    Three operations here are unsafe to run concurrently against a fresh file:
    switching journal mode to WAL and creating the schema tables both require
    SQLite to take an exclusive lock on the file, and if two threads race
    either one, SQLite raises `sqlite3.OperationalError: database is locked`
    immediately. That lock class is not covered by the busy-timeout retry,
    which only retries ordinary SQLITE_BUSY against an already-established
    file. (An earlier version of this fix serialized only the CREATE TABLE
    and left the WAL switch unguarded — a two-thread cold-start repro still
    reproduced the same error there, just on the PRAGMA statement instead.)
    The third is the legacy migration, which must run before any request can
    observe an empty `documents` table on a database that in fact holds the
    user's lists. Serializing this first-time setup behind a lock, keyed by
    path and checked with double-checked locking, removes the race: only one
    thread ever performs it for a given file. Every other connection then finds
    a file already in WAL mode with the schema present and the migration done,
    at which point re-issuing the same PRAGMAs (still done per-connection in
    `_connect`, since they are session settings) is a cheap, lock-free no-op.

    Ordering matters: the PRAGMAs run before anything that opens a transaction,
    because `PRAGMA journal_mode` is a no-op (silently, returning the current
    mode) when a transaction is already active.
    """
    if db_path in _schema_ready_paths:
        return
    with _schema_lock:
        if db_path in _schema_ready_paths:
            return
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS documents ("
            "  doc_key TEXT PRIMARY KEY,"
            "  revision INTEGER NOT NULL,"
            "  updated_at INTEGER NOT NULL,"
            "  doc TEXT NOT NULL)"
        )
        # (doc_key, revision) is the primary key, which gives SQLite the exact
        # index the history list, the single-revision fetch and the prune all
        # order by — no secondary index needed, and no way to record the same
        # revision of the same document twice.
        conn.execute(
            "CREATE TABLE IF NOT EXISTS document_history ("
            "  doc_key TEXT NOT NULL,"
            "  revision INTEGER NOT NULL,"
            "  updated_at INTEGER NOT NULL,"
            "  doc TEXT NOT NULL,"
            "  PRIMARY KEY (doc_key, revision))"
        )
        conn.commit()
        _migrate_legacy_state(conn)
        _schema_ready_paths.add(db_path)


def _connect() -> sqlite3.Connection:
    """Open a connection to the state database.

    The first connection to a given file must switch it to WAL mode, create the
    schema and run the legacy migration — all whole-file, one-time changes, so
    `_ensure_ready` serializes them to avoid concurrent cold starts colliding
    (see its docstring). Every connection, including that first one, still
    issues its own WAL/synchronous PRAGMAs here, because those are
    per-connection session settings; once a file is already ready this is a
    cheap, lock-free no-op. If anything below fails, the connection is closed
    before the error propagates, so no path can leak it.
    """
    db_path = str(_db_path())
    conn = sqlite3.connect(db_path, timeout=DB_BUSY_TIMEOUT_SECONDS)
    try:
        _ensure_ready(conn, db_path)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
    except Exception:
        conn.close()
        raise
    return conn


# =============================================================================
# Reading And Writing
# =============================================================================

def _empty_doc(document: str) -> dict[str, Any]:
    """A fresh copy of a document's empty state.

    Deep-copied rather than shared: these responses are handed to FastAPI's
    serializer and, in tests, straight to callers, and a single mutation of a
    module-level constant would silently corrupt the empty state for every
    later request in the process.
    """
    return copy.deepcopy(EMPTY_DOCUMENTS[document])


def _read_document(document: str) -> tuple[int, int, dict[str, Any]]:
    conn = _connect()
    try:
        row = conn.execute(
            "SELECT revision, updated_at, doc FROM documents WHERE doc_key = ?",
            (document,),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return 0, 0, _empty_doc(document)
    return row[0], row[1], json.loads(row[2])


def _current_row(conn: sqlite3.Connection, document: str) -> tuple[int, int, str] | None:
    return conn.execute(
        "SELECT revision, updated_at, doc FROM documents WHERE doc_key = ?",
        (document,),
    ).fetchone()


def _commit_revision(
    conn: sqlite3.Connection, document: str, revision: int, now: int, doc_text: str
) -> None:
    """Write the new current state, append it to history, and prune — in-place.

    Called only with the caller's `BEGIN IMMEDIATE` transaction already open, so
    all three statements land atomically and no reader can observe a document
    whose current revision is missing from its own history. The prune therefore
    opens no new race: it holds the same write lock every other writer must take
    before it can touch this table.

    The prune keeps the newest HISTORY_LIMIT revisions of THIS document and
    deletes the rest, so it is oldest-first by construction and self-correcting
    — if a row ever survived it (an interrupted older build, a hand-edited
    database), the next write removes it rather than leaving the table
    permanently over the cap.
    """
    conn.execute(
        "INSERT INTO documents (doc_key, revision, updated_at, doc) VALUES (?, ?, ?, ?) "
        "ON CONFLICT(doc_key) DO UPDATE SET revision = excluded.revision, "
        "updated_at = excluded.updated_at, doc = excluded.doc",
        (document, revision, now, doc_text),
    )
    conn.execute(
        "INSERT INTO document_history (doc_key, revision, updated_at, doc) "
        "VALUES (?, ?, ?, ?)",
        (document, revision, now, doc_text),
    )
    conn.execute(
        "DELETE FROM document_history WHERE doc_key = ? AND revision NOT IN ("
        "  SELECT revision FROM document_history WHERE doc_key = ? "
        "  ORDER BY revision DESC LIMIT ?)",
        (document, document, HISTORY_LIMIT),
    )
