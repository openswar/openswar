# SPDX-License-Identifier: Apache-2.0
"""Response shapes (see packages/api-schema/openapi.json for the full contract)."""

from __future__ import annotations

from typing import Any, Literal, NotRequired, TypedDict

AudioFormat = Literal["mp3", "opus", "aac", "flac", "wav", "pcm", "m4a", "ulaw"]
TranscriptFormat = Literal["json", "text", "srt", "vtt", "verbose_json"]


class WhoAmI(TypedDict):
    kind: Literal["anonymous", "static", "api_key", "user"]
    workspace_id: str | None
    scopes: list[str]
    api_key_id: str | None
    user_id: str | None


class ModelLicense(TypedDict):
    code: str
    weights: str
    commercial_use: bool


class Model(TypedDict):
    id: str
    object: Literal["model"]
    owned_by: str
    name: str
    capabilities: list[str]
    features: list[str]
    languages: list[str]
    license: ModelLicense
    loaded: bool
    settings_schema: dict[str, Any]


class ModelList(TypedDict):
    object: Literal["list"]
    data: list[Model]


class Voice(TypedDict):
    voice_id: str
    engine_id: str
    name: str
    language: str | None
    gender: Literal["female", "male"] | None
    category: str


class VoiceList(TypedDict):
    voices: list[Voice]


class Word(TypedDict):
    word: str
    start: float
    end: float
    speaker: NotRequired[str]  # "speaker_0", … when diarized


class Segment(TypedDict):
    id: int
    start: float
    end: float
    text: str
    speaker: NotRequired[str]


class Entity(TypedDict):
    """A detected identifier. Offsets and ``text`` are omitted/labelled when redacted."""

    type: str
    text: str
    start_char: NotRequired[int]
    end_char: NotRequired[int]
    start: NotRequired[float]
    end: NotRequired[float]


class AlignedWord(TypedDict):
    text: str
    start: float
    end: float
    loss: float


class AlignedCharacter(TypedDict):
    text: str
    start: float
    end: float


class Alignment(TypedDict):
    words: list[AlignedWord]
    characters: list[AlignedCharacter]
    loss: float


class CharacterTimeline(TypedDict):
    characters: list[str]
    character_start_times_seconds: list[float]
    character_end_times_seconds: list[float]


class TimedWord(TypedDict):
    text: str
    start: float
    end: float


class SpeechWithTimestamps(TypedDict):
    audio_base64: str
    content_type: str
    sample_rate: int
    duration_s: float
    alignment: CharacterTimeline
    normalized_alignment: CharacterTimeline
    words: list[TimedWord]
    timing_source: Literal["engine", "estimated"]


class Quota(TypedDict):
    limit: float | None  # monthly allowance; None = unlimited
    used: float
    resets_at: str


class LimitQuotas(TypedDict):
    tts_characters: Quota
    stt_seconds: Quota


class KeyLimits(TypedDict):
    requests_per_minute: int | None
    quotas: LimitQuotas


class Limits(TypedDict):
    requests_per_minute: int | None
    concurrency: int | None
    quotas: LimitQuotas
    overridden: bool
    """Whether the operator set limits for this workspace instead of the defaults."""
    key: KeyLimits | None
    """Caps of the calling API key, counted per key, when it has any."""


class AudioEvent(TypedDict):
    type: str  # "laughter", "applause", "music", …
    start: float
    end: float


class Transcription(TypedDict):
    text: str
    entities: NotRequired[list[Entity]]
    speakers: NotRequired[int]  # when diarized
    audio_events: NotRequired[list[AudioEvent]]


class VerboseTranscription(TypedDict):
    task: Literal["transcribe"]
    language: str
    duration: float
    text: str
    entities: NotRequired[list[Entity]]
    words: list[Word]
    segments: list[Segment]
    speakers: NotRequired[int]
    audio_events: NotRequired[list[AudioEvent]]


class HistoryItem(TypedDict):
    id: str
    kind: str
    model: str
    engine_id: str | None
    voice_id: str | None
    text: str
    settings: dict[str, Any]
    format: str
    content_type: str
    size_bytes: int
    sample_rate: int | None
    created_at: str
    audio_url: str
    transcript: NotRequired[dict[str, Any] | None]  # kind "stt", from get()


class HistoryPage(TypedDict):
    data: list[HistoryItem]
    next_cursor: str | None


class UsageTotals(TypedDict):
    requests: int
    errors: int
    characters: int
    audio_seconds: float


class UsageBucket(UsageTotals):
    period: str
    kind: Literal["tts", "stt", "tts_stream", "stt_stream", "isolation"]


# "from" is a keyword, so this one uses the functional syntax.
UsageSummary = TypedDict(
    "UsageSummary",
    {
        "from": str,
        "to": str,
        "granularity": Literal["day", "hour"],
        "data": list[UsageBucket],
        "totals": UsageTotals,
    },
)


class RequestLogEntry(TypedDict):
    id: str
    created_at: str
    kind: Literal["tts", "stt", "tts_stream", "stt_stream", "isolation"]
    model: str
    engine_id: str | None
    api_key_id: str | None
    user_id: str | None
    characters: int
    audio_seconds: float
    status: int
    latency_ms: int


class RequestLogPage(TypedDict):
    data: list[RequestLogEntry]
    next_cursor: str | None


class SingleUseToken(TypedDict):
    token: str
    type: Literal["realtime_transcription", "speech_stream"]
    expires_at: str  # ISO 8601


class AuditActor(TypedDict):
    type: Literal["user", "api_key", "operator", "system", "anonymous"]
    id: str | None
    label: str | None


class AuditTarget(TypedDict):
    type: str
    id: str


class AuditEvent(TypedDict):
    id: str
    created_at: str
    workspace_id: str | None
    action: str
    actor: AuditActor
    target: AuditTarget | None
    metadata: dict[str, Any]
    ip: str | None
    user_agent: str | None
    request_id: str | None


class AuditPage(TypedDict):
    data: list[AuditEvent]
    next_cursor: str | None


class WebhookEndpoint(TypedDict):
    id: str
    url: str
    description: str | None
    events: list[str]
    enabled: bool
    disabled_reason: str | None
    consecutive_failures: int
    created_at: str
    updated_at: str


class CreatedWebhookEndpoint(WebhookEndpoint):
    secret: str
    """The signing secret; shown only once."""


class WebhookList(TypedDict):
    data: list[WebhookEndpoint]
    event_types: list[str]


class WebhookDelivery(TypedDict):
    id: str
    event_id: str
    event_type: str
    status: Literal["pending", "succeeded", "failed"]
    attempts: int
    next_attempt_at: str | None
    last_status_code: int | None
    last_error: str | None
    last_response: str | None
    delivered_at: str | None
    created_at: str
    payload: dict[str, Any]


class WebhookDeliveryPage(TypedDict):
    data: list[WebhookDelivery]
    next_cursor: str | None


class WatermarkDetection(TypedDict):
    """Whether audio carries this instance's inaudible AI-speech watermark."""

    available: bool  # False when the worker has no watermark models: nothing was checked
    watermarked: bool
    probability: float  # share of the audio, 0..1, carrying the watermark
    message: str  # the 16-bit tag as 4 hex digits; empty when not watermarked
    own_message: bool  # the tag is this instance's own
    duration: float  # seconds of audio checked
