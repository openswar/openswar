# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from typing import Any, Literal, cast

import httpx

from ._errors import SwarError
from ._realtime import SpeechStream, TranscriptionStream
from ._shared import (
    FileInput,
    Settings,
    SpeechResponse,
    query,
    raise_for_status,
    read_file,
    speech_body,
    transcription_request,
)
from .types import (
    Alignment,
    AudioFormat,
    AuditEvent,
    AuditPage,
    CreatedWebhookEndpoint,
    HistoryItem,
    HistoryPage,
    Limits,
    ModelList,
    RequestLogEntry,
    RequestLogPage,
    SingleUseToken,
    SpeechWithTimestamps,
    Transcription,
    UsageSummary,
    VerboseTranscription,
    VoiceList,
    WatermarkDetection,
    WebhookDelivery,
    WebhookDeliveryPage,
    WebhookEndpoint,
    WebhookList,
    WhoAmI,
)


class Swar:
    """Synchronous OpenSwar API client. Reads SWAR_API_KEY and SWAR_BASE_URL by default."""

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        realtime_url: str | None = None,
        timeout: float | None = None,
        headers: Mapping[str, str] | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.settings = Settings.resolve(api_key, base_url, realtime_url, headers, timeout)
        self._http = http_client or httpx.Client(timeout=self.settings.timeout)
        self._owns_http = http_client is None
        self.speech = _Speech(self)
        self.transcriptions = _Transcriptions(self)
        self.translations = _Translations(self)
        self.models = _Models(self)
        self.voices = _Voices(self)
        self.history = _History(self)
        self.audit_log = _AuditLog(self)
        self.webhooks = _Webhooks(self)
        self.usage = _Usage(self)
        self.alignment = _Alignment(self)
        self.audio = _Audio(self)

    def __enter__(self) -> Swar:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def close(self) -> None:
        if self._owns_http:
            self._http.close()

    def _request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        url = f"{self.settings.base_url}{path}"
        try:
            response = self._http.request(method, url, headers=self.settings.headers, **kwargs)
        except httpx.TimeoutException as error:
            raise SwarError(0, "Request timed out", str(error)) from error
        except httpx.HTTPError as error:
            raise SwarError(0, "Network error", str(error)) from error
        raise_for_status(response)
        return response

    def _json(self, method: str, path: str, **kwargs: Any) -> Any:
        return self._request(method, path, **kwargs).json()

    def single_use_token(self, type: str, *, ttl_seconds: int | None = None) -> SingleUseToken:
        """Mints a token that opens one realtime session ("realtime_transcription" or
        "speech_stream") for a browser that must not hold an API key; max 900 s."""
        body: dict[str, Any] = {"type": type}
        if ttl_seconds is not None:
            body["ttl_seconds"] = ttl_seconds
        return cast(SingleUseToken, self._json("POST", "/v1/single-use-tokens", json=body))

    def limits(self) -> Limits:
        """Rate limit, concurrency cap and this month's quotas for the calling workspace."""
        return cast(Limits, self._json("GET", "/v1/limits"))

    def whoami(self) -> WhoAmI:
        """The calling credential: kind, workspace and scopes."""
        return cast(WhoAmI, self._json("GET", "/v1/whoami"))


class _Resource:
    def __init__(self, client: Swar) -> None:
        self._client = client


class _Speech(_Resource):
    def create(
        self,
        *,
        input: str,
        voice: str = "af_heart",
        model: str = "tts-1",
        response_format: AudioFormat | None = None,
        speed: float | None = None,
        language: str | None = None,
        instructions: str | None = None,
        settings: Mapping[str, Any] | None = None,
        store: bool | None = None,
        pronunciation_dictionaries: Sequence[str] | None = None,
        apply_text_normalization: Literal["auto", "on", "off"] | None = None,
        effects: Mapping[str, Any] | None = None,
    ) -> SpeechResponse:
        """Text to speech; returns the whole audio."""
        body = speech_body(
            model=model, voice=voice, input=input, response_format=response_format, speed=speed,
            language=language, instructions=instructions, settings=settings, store=store,
            pronunciation_dictionaries=pronunciation_dictionaries,
            apply_text_normalization=apply_text_normalization,
            effects=effects,
        )  # fmt: skip
        response = self._client._request("POST", "/v1/audio/speech", json=body)
        return SpeechResponse(response.content, response.headers)

    def with_timestamps(
        self,
        *,
        input: str,
        voice: str = "af_heart",
        model: str = "tts-1",
        response_format: AudioFormat | None = None,
        speed: float | None = None,
        language: str | None = None,
        instructions: str | None = None,
        settings: Mapping[str, Any] | None = None,
        store: bool | None = None,
        pronunciation_dictionaries: Sequence[str] | None = None,
        apply_text_normalization: Literal["auto", "on", "off"] | None = None,
        effects: Mapping[str, Any] | None = None,
    ) -> SpeechWithTimestamps:
        """Text to speech plus character and word timings (audio is base64)."""
        body = speech_body(
            model=model, voice=voice, input=input, response_format=response_format, speed=speed,
            language=language, instructions=instructions, settings=settings, store=store,
            pronunciation_dictionaries=pronunciation_dictionaries,
            apply_text_normalization=apply_text_normalization,
            effects=effects,
        )  # fmt: skip
        response = self._client._request("POST", "/v1/audio/speech/with-timestamps", json=body)
        return cast(SpeechWithTimestamps, response.json())

    def iter_bytes(
        self,
        *,
        input: str,
        voice: str = "af_heart",
        model: str = "tts-1",
        response_format: AudioFormat | None = None,
        speed: float | None = None,
        language: str | None = None,
        settings: Mapping[str, Any] | None = None,
        store: bool | None = None,
        pronunciation_dictionaries: Sequence[str] | None = None,
        apply_text_normalization: Literal["auto", "on", "off"] | None = None,
        effects: Mapping[str, Any] | None = None,
    ) -> Iterator[bytes]:
        """Text to speech, yielding audio chunks as the server produces them."""
        body = speech_body(
            model=model, voice=voice, input=input, response_format=response_format, speed=speed,
            language=language, instructions=None, settings=settings, store=store,
            pronunciation_dictionaries=pronunciation_dictionaries,
            apply_text_normalization=apply_text_normalization,
            effects=effects,
        )  # fmt: skip
        c = self._client
        try:
            with c._http.stream(
                "POST",
                f"{c.settings.base_url}/v1/audio/speech",
                json=body,
                headers=c.settings.headers,
            ) as response:
                raise_for_status(response)
                yield from response.iter_bytes()
        except httpx.HTTPError as error:
            raise SwarError(0, "Network error", str(error)) from error

    def stream(self, *, voice: str, **session: Any) -> SpeechStream:
        """Streaming speech over WebSocket: append text as it comes, read audio as it is made."""
        s = self._client.settings
        return SpeechStream(
            s.ws_url(s.base_url, "/v1/audio/speech/stream"), s.headers, {"voice": voice, **session}
        )


class _Transcriptions(_Resource):
    def _post(self, file: FileInput, response_format: str, **kwargs: Any) -> httpx.Response:
        request = transcription_request(file=file, response_format=response_format, **kwargs)
        return self._client._request("POST", "/v1/audio/transcriptions", **request)

    def create(
        self,
        *,
        file: FileInput,
        filename: str | None = None,
        model: str = "whisper-1",
        language: str | None = None,
        prompt: str | None = None,
        keyterms: list[str] | None = None,
        entity_detection: list[str] | None = None,
        redact: bool | None = None,
        diarize: bool | None = None,
        num_speakers: int | None = None,
        tag_audio_events: bool | None = None,
        store: bool | None = None,
    ) -> Transcription:
        """Speech to text; returns ``{"text": ...}``."""
        response = self._post(
            file, "json", filename=filename, model=model, language=language, prompt=prompt,
            timestamp_granularities=None, keyterms=keyterms,
            entity_detection=entity_detection, redact=redact,
            diarize=diarize, num_speakers=num_speakers,
            tag_audio_events=tag_audio_events,
            store=store,
        )  # fmt: skip
        return cast(Transcription, response.json())

    def verbose(
        self,
        *,
        file: FileInput,
        filename: str | None = None,
        model: str = "whisper-1",
        language: str | None = None,
        prompt: str | None = None,
        keyterms: list[str] | None = None,
        entity_detection: list[str] | None = None,
        redact: bool | None = None,
        diarize: bool | None = None,
        num_speakers: int | None = None,
        tag_audio_events: bool | None = None,
        store: bool | None = None,
    ) -> VerboseTranscription:
        """Speech to text with language, duration, word timings and segments."""
        response = self._post(
            file, "verbose_json", filename=filename, model=model, language=language, prompt=prompt,
            timestamp_granularities=["word", "segment"], keyterms=keyterms,
            entity_detection=entity_detection, redact=redact,
            diarize=diarize, num_speakers=num_speakers,
            tag_audio_events=tag_audio_events,
            store=store,
        )  # fmt: skip
        return cast(VerboseTranscription, response.json())

    def text(
        self,
        *,
        file: FileInput,
        response_format: str = "text",
        filename: str | None = None,
        model: str = "whisper-1",
        language: str | None = None,
        keyterms: list[str] | None = None,
        entity_detection: list[str] | None = None,
        redact: bool | None = None,
        diarize: bool | None = None,
        num_speakers: int | None = None,
        tag_audio_events: bool | None = None,
        store: bool | None = None,
    ) -> str:
        """Plain text or subtitles: ``response_format`` is "text", "srt" or "vtt"."""
        if response_format not in ("text", "srt", "vtt"):
            raise ValueError("response_format must be 'text', 'srt' or 'vtt'")
        return self._post(
            file, response_format, filename=filename, model=model, language=language, prompt=None,
            timestamp_granularities=None, keyterms=keyterms,
            entity_detection=entity_detection, redact=redact,
            diarize=diarize, num_speakers=num_speakers,
            tag_audio_events=tag_audio_events,
            store=store,
        ).text  # fmt: skip

    def stream(self, **session: Any) -> TranscriptionStream:
        """Realtime transcription over WebSocket: send PCM, receive partial and final text."""
        s = self._client.settings
        return TranscriptionStream(
            s.ws_url(s.realtime_url, "/v1/audio/transcriptions/stream"), s.headers, session
        )


class _Translations(_Resource):
    """Speech in any language to English text (OpenAI-compatible)."""

    def _post(self, file: FileInput, response_format: str, **kwargs: Any) -> httpx.Response:
        request = transcription_request(
            file=file, response_format=response_format, language=None,
            timestamp_granularities=None, keyterms=None, **kwargs,
        )  # fmt: skip
        return self._client._request("POST", "/v1/audio/translations", **request)

    def create(
        self,
        *,
        file: FileInput,
        filename: str | None = None,
        model: str = "whisper-1",
        prompt: str | None = None,
    ) -> Transcription:
        """English text; ``prompt`` (in English) guides spelling and style."""
        response = self._post(file, "json", filename=filename, model=model, prompt=prompt)
        return cast(Transcription, response.json())

    def verbose(
        self,
        *,
        file: FileInput,
        filename: str | None = None,
        model: str = "whisper-1",
        prompt: str | None = None,
    ) -> VerboseTranscription:
        """English text with the detected source language, duration, words and segments."""
        response = self._post(file, "verbose_json", filename=filename, model=model, prompt=prompt)
        return cast(VerboseTranscription, response.json())


class _Alignment(_Resource):
    def create(
        self,
        *,
        file: FileInput,
        text: str,
        filename: str | None = None,
        language: str | None = None,
    ) -> Alignment:
        """Timings for every word and character of ``text``, the exact words spoken."""
        name, content = read_file(file, filename)
        data = {"text": text, **({"language": language} if language else {})}
        response = self._client._request(
            "POST", "/v1/forced-alignment", data=data, files={"file": (name, content)}
        )
        return cast(Alignment, response.json())


class _Audio(_Resource):
    def redact(
        self,
        *,
        file: FileInput,
        filename: str | None = None,
        model: str | None = None,
        language: str | None = None,
        entity_detection: list[str] | None = None,
        mode: str = "beep",
        response_format: str = "mp3",
    ) -> SpeechResponse:
        """The audio with detected personal information bleeped (or silenced) out."""
        name, content = read_file(file, filename)
        data: dict[str, str] = {"mode": mode, "response_format": response_format}
        if model:
            data["model"] = model
        if language:
            data["language"] = language
        if entity_detection:
            data["entity_detection"] = ",".join(entity_detection)
        response = self._client._request(
            "POST", "/v1/audio/redact", data=data, files={"file": (name, content)}
        )
        return SpeechResponse(response.content, response.headers)

    def isolate(
        self,
        *,
        file: FileInput,
        filename: str | None = None,
        model: str | None = None,
        attenuation_limit_db: float | None = None,
        response_format: str = "mp3",
    ) -> SpeechResponse:
        """The audio with background noise removed and the voice kept (48 kHz).

        ``attenuation_limit_db`` caps how much background is removed (0, the default,
        removes as much as possible; 12 keeps some room tone).
        """
        name, content = read_file(file, filename)
        data: dict[str, str] = {"response_format": response_format}
        if model:
            data["model"] = model
        if attenuation_limit_db is not None:
            data["attenuation_limit_db"] = str(attenuation_limit_db)
        response = self._client._request(
            "POST", "/v1/audio/isolation", data=data, files={"file": (name, content)}
        )
        return SpeechResponse(response.content, response.headers)

    def detect(self, *, file: FileInput, filename: str | None = None) -> WatermarkDetection:
        """Whether the audio carries the inaudible watermark OpenSwar adds to speech output.

        Detects it through compression and resampling. Absence proves nothing: editing or
        re-recording can remove a watermark.
        """
        name, content = read_file(file, filename)
        return cast(
            WatermarkDetection,
            self._client._json("POST", "/v1/detect", files={"file": (name, content)}),
        )


class _Models(_Resource):
    def list(self) -> ModelList:
        return cast(ModelList, self._client._json("GET", "/v1/models"))


class _Voices(_Resource):
    def list(self, *, language: str | None = None, engine_id: str | None = None) -> VoiceList:
        q = query({"language": language, "engine_id": engine_id})
        return cast(VoiceList, self._client._json("GET", f"/v1/voices{q}"))


class _AuditLog(_Resource):
    def list(
        self,
        *,
        action: str | None = None,
        actor_id: str | None = None,
        from_: str | None = None,
        to: str | None = None,
        workspace_id: str | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> AuditPage:
        """Audit events, newest first (``from_``/``to`` are ISO 8601 times)."""
        q = query(
            {
                "action": action,
                "actor_id": actor_id,
                "from": from_,
                "to": to,
                "workspace_id": workspace_id,
                "limit": limit,
                "cursor": cursor,
            }
        )
        return cast(AuditPage, self._client._json("GET", f"/v1/audit-log{q}"))

    def iterate(
        self,
        *,
        action: str | None = None,
        from_: str | None = None,
        to: str | None = None,
        limit: int | None = None,
    ) -> Iterator[AuditEvent]:
        """Every matching event, newest first, fetching pages as needed."""
        cursor: str | None = None
        while True:
            page = self.list(action=action, from_=from_, to=to, limit=limit, cursor=cursor)
            yield from page["data"]
            cursor = page["next_cursor"]
            if not cursor:
                return

    def export(
        self,
        *,
        format: Literal["jsonl", "csv"] = "jsonl",
        action: str | None = None,
        from_: str | None = None,
        to: str | None = None,
        workspace_id: str | None = None,
    ) -> bytes:
        """Every matching event as JSON Lines or CSV, for loading into a SIEM."""
        q = query(
            {
                "format": format,
                "action": action,
                "from": from_,
                "to": to,
                "workspace_id": workspace_id,
            }
        )
        return (self._client._request("GET", f"/v1/audit-log/export{q}")).content


class _Webhooks(_Resource):
    """Webhook endpoints: OpenSwar POSTs signed events to them (see :func:`swar.verify_webhook`)."""

    def list(self) -> WebhookList:
        return cast(WebhookList, self._client._json("GET", "/v1/webhooks"))

    def create(
        self, url: str, events: Sequence[str], *, description: str | None = None
    ) -> CreatedWebhookEndpoint:
        """Adds an endpoint. The returned ``secret`` is shown only once."""
        body: dict[str, Any] = {"url": url, "events": list(events)}
        if description is not None:
            body["description"] = description
        return cast(CreatedWebhookEndpoint, self._client._json("POST", "/v1/webhooks", json=body))

    def get(self, id: str) -> WebhookEndpoint:
        return cast(WebhookEndpoint, self._client._json("GET", f"/v1/webhooks/{_q(id)}"))

    def update(
        self,
        id: str,
        *,
        url: str | None = None,
        description: str | None = None,
        events: Sequence[str] | None = None,
        enabled: bool | None = None,
    ) -> WebhookEndpoint:
        body: dict[str, Any] = {}
        if url is not None:
            body["url"] = url
        if description is not None:
            body["description"] = description
        if events is not None:
            body["events"] = list(events)
        if enabled is not None:
            body["enabled"] = enabled
        return cast(
            WebhookEndpoint,
            self._client._json("PATCH", f"/v1/webhooks/{_q(id)}", json=body),
        )

    def delete(self, id: str) -> None:
        self._client._request("DELETE", f"/v1/webhooks/{_q(id)}")

    def rotate_secret(self, id: str) -> str:
        """Replaces the signing secret and returns the new one (shown only once)."""
        body = self._client._json("POST", f"/v1/webhooks/{_q(id)}/rotate-secret")
        return cast(str, body["secret"])

    def test(self, id: str) -> WebhookDelivery:
        """Sends a ``webhook.test`` event now and returns the delivery."""
        return cast(WebhookDelivery, self._client._json("POST", f"/v1/webhooks/{_q(id)}/test"))

    def deliveries(
        self,
        id: str,
        *,
        status: Literal["pending", "succeeded", "failed"] | None = None,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> WebhookDeliveryPage:
        q = query({"status": status, "limit": limit, "cursor": cursor})
        return cast(
            WebhookDeliveryPage,
            self._client._json("GET", f"/v1/webhooks/{_q(id)}/deliveries{q}"),
        )

    def retry(self, id: str, delivery_id: str) -> WebhookDelivery:
        """Sends a delivery again now, with the same event id."""
        path = f"/v1/webhooks/{_q(id)}/deliveries/{_q(delivery_id)}/retry"
        return cast(WebhookDelivery, self._client._json("POST", path))


class _History(_Resource):
    def list(
        self, *, limit: int | None = None, cursor: str | None = None, kind: str | None = None
    ) -> HistoryPage:
        q = query({"limit": limit, "cursor": cursor, "kind": kind})
        return cast(HistoryPage, self._client._json("GET", f"/v1/history{q}"))

    def iterate(
        self, *, limit: int | None = None, kind: str | None = None
    ) -> Iterator[HistoryItem]:
        """Every item, newest first, fetching pages as needed."""
        cursor: str | None = None
        while True:
            page = self.list(limit=limit, cursor=cursor, kind=kind)
            yield from page["data"]
            cursor = page["next_cursor"]
            if not cursor:
                return

    def update_transcript(self, id: str, transcript: dict[str, Any]) -> HistoryItem:
        """Replaces a transcript item's transcript (verbose_json shape) with an edited one."""
        return cast(
            HistoryItem,
            self._client._json("PATCH", f"/v1/history/{_seg(id)}", json={"transcript": transcript}),
        )

    def get(self, id: str) -> HistoryItem:
        return cast(HistoryItem, self._client._json("GET", f"/v1/history/{_seg(id)}"))

    def audio(self, id: str) -> SpeechResponse:
        response = self._client._request("GET", f"/v1/history/{_seg(id)}/audio")
        return SpeechResponse(response.content, response.headers)

    def delete(self, id: str) -> None:
        self._client._request("DELETE", f"/v1/history/{_seg(id)}")


class _Usage(_Resource):
    def summary(
        self, *, from_: str | None = None, to: str | None = None, granularity: str | None = None
    ) -> UsageSummary:
        """Totals per period and kind. ``from_``/``to`` are ISO 8601 timestamps."""
        q = query({"from": from_, "to": to, "granularity": granularity})
        return cast(UsageSummary, self._client._json("GET", f"/v1/usage{q}"))

    def requests(
        self, *, limit: int | None = None, cursor: str | None = None, kind: str | None = None
    ) -> RequestLogPage:
        q = query({"limit": limit, "cursor": cursor, "kind": kind})
        return cast(RequestLogPage, self._client._json("GET", f"/v1/usage/requests{q}"))

    def iterate_requests(
        self, *, limit: int | None = None, kind: str | None = None
    ) -> Iterator[RequestLogEntry]:
        cursor: str | None = None
        while True:
            page = self.requests(limit=limit, cursor=cursor, kind=kind)
            yield from page["data"]
            cursor = page["next_cursor"]
            if not cursor:
                return


def _seg(value: str) -> str:
    from urllib.parse import quote

    return quote(value, safe="")


def _q(value: str) -> str:
    return _seg(value)
