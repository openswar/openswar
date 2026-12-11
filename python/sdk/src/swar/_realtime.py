# SPDX-License-Identifier: Apache-2.0
"""Realtime WebSocket sessions (contract: packages/api-schema/asyncapi.yaml)."""

from __future__ import annotations

import base64
import json
from collections.abc import Iterator, Mapping
from contextlib import ExitStack, suppress
from typing import Any

from websockets.exceptions import ConnectionClosed, ConnectionClosedOK, InvalidStatus
from websockets.sync.client import ClientConnection, connect

from ._errors import SwarError

Event = dict[str, Any]


class _Session:
    """A WebSocket session; use it as a context manager and iterate ``events()``."""

    def __init__(self, url: str, headers: Mapping[str, str], update: Mapping[str, Any]) -> None:
        self._url = url
        self._headers = {k: v for k, v in headers.items() if k != "user-agent"}
        self._update = {k: v for k, v in update.items() if v is not None}
        self._ws: ClientConnection | None = None
        self._stack = ExitStack()

    def __enter__(self) -> _Session:
        self.connect()
        return self

    def __exit__(self, *_: object) -> None:
        self.disconnect()

    def disconnect(self) -> None:
        """Closes the connection immediately."""
        self._stack.close()
        self._ws = None

    def connect(self) -> None:
        try:
            self._ws = self._stack.enter_context(
                connect(self._url, additional_headers=self._headers, max_size=4 * 1024 * 1024)
            )
        except InvalidStatus as error:
            status = error.response.status_code
            body = error.response.body or b""
            detail = None
            with suppress(ValueError, AttributeError):
                detail = json.loads(body).get("detail")
            raise SwarError(status, "WebSocket upgrade rejected", detail) from error
        except OSError as error:
            raise SwarError(0, "Network error", str(error)) from error
        self._send({"type": "session.update", **self._update})

    @property
    def _socket(self) -> ClientConnection:
        if self._ws is None:
            raise SwarError(
                0, "Session is not connected", "use it in a with block or call connect()"
            )
        return self._ws

    def _send(self, event: Event) -> None:
        self._socket.send(json.dumps(event))

    def events(self) -> Iterator[Event]:
        """Server events in order, until the server closes the session."""
        while True:
            try:
                message = self._socket.recv()
            except ConnectionClosedOK:
                return
            except ConnectionClosed as error:
                code = error.rcvd.code if error.rcvd else 1006
                reason = error.rcvd.reason if error.rcvd else None
                raise SwarError(code, "WebSocket closed", reason or None) from error
            if isinstance(message, str):
                yield json.loads(message)

    def next(self, type: str | None = None) -> Event | None:
        """The next event (of ``type``, if given), or None once the session ended."""
        for event in self.events():
            if type is None or event.get("type") == type:
                return event
        return None


class SpeechStream(_Session):
    """``/v1/audio/speech/stream``: text in, audio out."""

    def __enter__(self) -> SpeechStream:
        self.connect()
        return self

    def update(self, **settings: Any) -> None:
        """Changes settings (``voice`` is required) for text appended after this call."""
        self._send({"type": "session.update", **settings})

    def append(self, text: str) -> None:
        self._send({"type": "text.append", "text": text})

    def flush(self) -> None:
        self._send({"type": "text.flush"})

    def close(self) -> None:
        """Finishes speaking; the server reports usage in ``session.closed`` and closes."""
        self._send({"type": "session.close"})

    def audio(self) -> Iterator[bytes]:
        """Decoded audio of each ``audio.delta`` until the session ends."""
        for event in self.events():
            kind = event.get("type")
            if kind == "audio.delta":
                yield base64.b64decode(event["audio"])
            elif kind == "error" and event.get("fatal"):
                raise SwarError(0, str(event.get("code")), event.get("message"))
            elif kind == "session.closed":
                return


class TranscriptionStream(_Session):
    """``/v1/audio/transcriptions/stream``: PCM in, transcripts out."""

    def __enter__(self) -> TranscriptionStream:
        self.connect()
        return self

    def send(self, pcm: bytes) -> None:
        """Mono 16-bit little-endian PCM at the session sample rate (about 100 ms per call)."""
        self._socket.send(pcm)

    def commit(self) -> None:
        """Ends the current utterance now (push-to-talk release)."""
        self._send({"type": "audio.commit"})

    def close(self) -> None:
        """Finalizes pending audio; the server reports usage in ``session.closed`` and closes."""
        self._send({"type": "session.close"})
