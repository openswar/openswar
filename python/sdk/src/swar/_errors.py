# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

from typing import Any

import httpx


class SwarError(Exception):
    """An RFC 9457 problem returned by the API, or a transport failure (status 0)."""

    def __init__(
        self,
        status: int,
        title: str,
        detail: str | None = None,
        type: str = "about:blank",
        errors: Any = None,
    ) -> None:
        super().__init__(f"{title}: {detail}" if detail else title)
        self.status = status
        self.title = title
        self.detail = detail
        self.type = type
        self.errors = errors

    @classmethod
    def from_response(cls, response: httpx.Response) -> SwarError:
        try:
            body = response.json()
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}

        def text(key: str) -> str | None:
            value = body.get(key)
            return value if isinstance(value, str) else None

        return cls(
            response.status_code,
            text("title") or response.reason_phrase or f"HTTP {response.status_code}",
            text("detail") or text("message"),
            text("type") or "about:blank",
            body.get("errors"),
        )
