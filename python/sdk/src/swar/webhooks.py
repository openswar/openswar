# SPDX-License-Identifier: Apache-2.0
"""Verifying OpenSwar webhook signatures (Standard Webhooks format)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from collections.abc import Mapping
from typing import Any

TOLERANCE_SECONDS = 5 * 60
"""Messages older or newer than this are refused (replay protection)."""


class WebhookVerificationError(Exception):
    """The message is not a valid, fresh webhook signed with this secret."""


def _header(headers: Mapping[str, str], name: str) -> str:
    value = headers.get(name)
    if value is None:
        # Plain dicts are case-sensitive; HTTP frameworks' header maps usually are not.
        value = next((v for k, v in headers.items() if k.lower() == name), None)
    if not value:
        raise WebhookVerificationError(f"Missing {name} header")
    return value


def verify_webhook(
    secret: str,
    headers: Mapping[str, str],
    body: str | bytes,
    *,
    tolerance_seconds: int = TOLERANCE_SECONDS,
    now: float | None = None,
) -> dict[str, Any]:
    """Checks a webhook's signature and age and returns the parsed event
    (``{"type", "timestamp", "data"}``). Pass the raw request body exactly as received.

    Raises :class:`WebhookVerificationError`.
    """
    msg_id = _header(headers, "webhook-id")
    timestamp = _header(headers, "webhook-timestamp")
    signatures = _header(headers, "webhook-signature")
    try:
        ts = int(timestamp)
    except ValueError as error:
        raise WebhookVerificationError("Invalid webhook-timestamp") from error
    current = time.time() if now is None else now
    if abs(current - ts) > tolerance_seconds:
        raise WebhookVerificationError("Message timestamp is outside the allowed window")

    raw = body.encode() if isinstance(body, str) else body
    key = base64.b64decode(secret.removeprefix("whsec_"))
    mac = hmac.new(key, f"{msg_id}.{ts}.".encode() + raw, hashlib.sha256).digest()
    expected = base64.b64encode(mac).decode()
    for part in signatures.split(" "):
        version, _, sig = part.partition(",")
        if version == "v1" and hmac.compare_digest(sig, expected):
            break
    else:
        raise WebhookVerificationError("No matching signature")
    try:
        event: dict[str, Any] = json.loads(raw)
    except ValueError as error:
        raise WebhookVerificationError("Body is not JSON") from error
    return event
