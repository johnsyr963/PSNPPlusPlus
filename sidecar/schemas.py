"""
PSNP++ - Sync Schemas
=====================

The request bodies the sync routes accept and the 409 conflict answer they send
back, kept apart from the routes so the wire shapes read in one place.

Author:  Trippixn
Website: trippixn.com/psnppp
Server:  discord.gg/syria
"""

from __future__ import annotations

import json
from typing import Any

from fastapi.responses import JSONResponse
from pydantic import BaseModel

from store import _empty_doc

# =============================================================================
# Request Bodies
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


# =============================================================================
# Responses
# =============================================================================


def conflict_response(document: str, row: tuple[int, int, str] | None) -> JSONResponse:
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
