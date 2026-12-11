# SPDX-License-Identifier: Apache-2.0
"""Request building shared by the sync and async clients."""

from __future__ import annotations

import os
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any, Union
from urllib.parse import urlencode, urlsplit, urlunsplit

import httpx

from ._errors import SwarError

FileInput = Union[bytes, bytearray, str, "os.PathLike[str]", IO[bytes]]

DEFAULT_BASE_URL = "http://localhost:8080"
DEFAULT_TIMEOUT = 120.0


@dataclass(frozen=True)
class Settings:
    base_url: str
    realtime_url: str
    api_key: str | None
    headers: dict[str, str]
    timeout: float

    @classmethod
    def resolve(
        cls,
        api_key: str | None,
        base_url: str | None,
        realtime_url: str | None,
        headers: Mapping[str, str] | None,
        timeout: float | None,
    ) -> Settings:
        base = (base_url or os.environ.get("SWAR_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        realtime = (realtime_url or os.environ.get("SWAR_REALTIME_URL") or base).rstrip("/")
        key = api_key or os.environ.get("SWAR_API_KEY")
        all_headers = {"user-agent": "swar-python/0.1.0-rc.1", **(headers or {})}
        if key:
            all_headers["authorization"] = f"Bearer {key}"
        return cls(
            base, realtime, key, all_headers, DEFAULT_TIMEOUT if timeout is None else timeout
        )

    def ws_url(self, base: str, path: str) -> str:
        parts = urlsplit(f"{base}{path}")
        scheme = {"https": "wss", "http": "ws"}.get(parts.scheme, parts.scheme)
        return urlunsplit((scheme, parts.netloc, parts.path, parts.query, ""))


def drop_none(values: Mapping[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in values.items() if v is not None}


def query(values: Mapping[str, Any]) -> str:
    q = urlencode(drop_none(values))
    return f"?{q}" if q else ""


def raise_for_status(response: httpx.Response) -> None:
    if response.is_error:
        response.read()
        raise SwarError.from_response(response)


def speech_body(
    *,
    model: str,
    voice: str,
    input: str,
    response_format: str | None,
    speed: float | None,
    language: str | None,
    instructions: str | None,
    settings: Mapping[str, Any] | None,
    store: bool | None,
    pronunciation_dictionaries: Sequence[str] | None = None,
    apply_text_normalization: str | None = None,
    effects: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    return drop_none(
        {
            "model": model,
            "voice": voice,
            "input": input,
            "response_format": response_format,
            "speed": speed,
            "language": language,
            "instructions": instructions,
            "apply_text_normalization": apply_text_normalization,
            "effects": dict(effects) if effects else None,
            "pronunciation_dictionaries": list(pronunciation_dictionaries)
            if pronunciation_dictionaries
            else None,
            "settings": dict(settings) if settings is not None else None,
            "store": store,
        }
    )


def read_file(file: FileInput, filename: str | None) -> tuple[str, bytes]:
    if isinstance(file, (bytes, bytearray)):
        return filename or "audio", bytes(file)
    if isinstance(file, (str, os.PathLike)):
        path = Path(file)
        return filename or path.name, path.read_bytes()
    name = getattr(file, "name", None)
    default = Path(name).name if isinstance(name, str) else "audio"
    return filename or default, file.read()


def transcription_request(
    *,
    file: FileInput,
    filename: str | None,
    model: str,
    response_format: str,
    language: str | None,
    prompt: str | None,
    timestamp_granularities: list[str] | None,
    keyterms: list[str] | None,
    entity_detection: Sequence[str] | None = None,
    redact: bool | None = None,
    diarize: bool | None = None,
    num_speakers: int | None = None,
    tag_audio_events: bool | None = None,
    store: bool | None = None,
) -> dict[str, Any]:
    name, content = read_file(file, filename)
    data: dict[str, Any] = drop_none(
        {"model": model, "response_format": response_format, "language": language, "prompt": prompt}
    )
    if timestamp_granularities:
        data["timestamp_granularities[]"] = list(timestamp_granularities)
    if keyterms:
        data["keyterms[]"] = list(keyterms)
    if entity_detection:
        data["entity_detection"] = ",".join(entity_detection)
    if redact is not None:
        data["redact"] = "true" if redact else "false"
    if diarize:
        data["diarize"] = "true"
    if num_speakers is not None:
        data["num_speakers"] = str(num_speakers)
    if tag_audio_events:
        data["tag_audio_events"] = "true"
    if store is False:
        data["store"] = "false"
    # httpx writes data fields before files; the server reads fields that precede the file.
    return {"data": data, "files": {"file": (name, content)}}


class SpeechResponse:
    """Generated audio with its metadata."""

    def __init__(self, content: bytes, headers: httpx.Headers) -> None:
        self.content = content
        self.headers = headers

    @property
    def content_type(self) -> str:
        return str(self.headers.get("content-type", "application/octet-stream"))

    @property
    def sample_rate(self) -> int | None:
        value = self.headers.get("x-swar-sample-rate")
        return int(value) if value else None

    @property
    def history_item_id(self) -> str | None:
        """Id of the saved history item, when the output was stored."""
        value = self.headers.get("x-swar-history-item-id")
        return str(value) if value else None

    def write_to(self, path: str | os.PathLike[str]) -> None:
        Path(path).write_bytes(self.content)
