# SPDX-License-Identifier: Apache-2.0
"""Engine manifest schema.

Every engine ships one YAML manifest in ``models/registry/``. The manifest is the
single source of truth for what an engine can do, what hardware it needs and,
critically, under which licenses its code and weights are distributed.
"""

from __future__ import annotations

from datetime import date
from enum import StrEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator


class Capability(StrEnum):
    TTS = "tts"
    STREAMING_TTS = "streaming_tts"
    STT = "stt"
    STREAMING_STT = "streaming_stt"
    VOICE_CLONE = "voice_clone"
    VOICE_DESIGN = "voice_design"
    VOICE_CONVERSION = "voice_conversion"
    SEPARATION = "separation"
    DENOISE = "denoise"
    SFX = "sfx"
    MUSIC = "music"
    ALIGN = "align"
    DIARIZE = "diarize"
    LIPSYNC = "lipsync"
    SPEAKER_EMBED = "speaker_embed"
    AUDIO_EVENTS = "audio_events"  # non-speech sounds with times (laughter, applause, …)
    LLM = "llm"
    WATERMARK = "watermark"


class Feature(StrEnum):
    """Fine-grained features within a capability; drive UI affordances."""

    AUDIO_TAGS = "audio_tags"
    DIALOGUE = "dialogue"
    WORD_TIMESTAMPS = "word_timestamps"
    LANGUAGE_DETECT = "language_detect"
    HOTWORDS = "hotwords"
    TRANSLATION = "translation"
    INSTRUCT = "instruct"
    LOOPING = "looping"
    LYRICS = "lyrics"
    INPAINT = "inpaint"
    PHONEMES = "phonemes"  # accepts explicit IPA for parts of the input
    TEXT_NORMALIZATION = "text_normalization"  # reads currency, dates, units etc. itself


class Runtime(StrEnum):
    PYTORCH = "pytorch"
    ONNX = "onnx"
    GGML = "ggml"
    MLX = "mlx"
    CTRANSLATE2 = "ctranslate2"
    VLLM = "vllm"
    REMOTE = "remote"  # bring-your-own provider over HTTP


class License(BaseModel):
    model_config = ConfigDict(extra="forbid")

    spdx: str = Field(description="SPDX id, or LicenseRef-<name> for non-SPDX licenses")
    url: HttpUrl | None = None
    commercial_use: bool
    attribution: str | None = Field(default=None, description="Text that must be shown to users")


class LicenseEvidence(BaseModel):
    """Where a declared license can be re-checked; ``tools/verify_licenses.py`` compares the
    upstream metadata with the declared SPDX id on a schedule."""

    model_config = ConfigDict(extra="forbid")

    applies_to: Literal["code", "weights"]
    source: Literal["github", "huggingface", "modelscope"]
    repo: str = Field(pattern=r"^[\w.-]+/[\w.-]+$", description="owner/name")
    spdx: str | None = Field(
        default=None,
        description="License this source must show, when the declared license combines several "
        "(e.g. weights 'MIT AND Apache-2.0' from two models); defaults to the declared SPDX id",
    )


class Licensing(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: License
    weights: License | None = Field(default=None, description="None for remote providers")
    verified: bool = Field(
        default=False, description="A maintainer has read the actual license files"
    )
    verified_on: date | None = None
    evidence: list[LicenseEvidence] = Field(default_factory=list)
    notes: str | None = None

    @model_validator(mode="after")
    def _verified_needs_evidence(self) -> Licensing:
        if not self.verified:
            return self
        if self.verified_on is None:
            raise ValueError("verified licensing must record verified_on")
        covered = {e.applies_to for e in self.evidence}
        needed = {"code"} | ({"weights"} if self.weights is not None else set())
        if missing := needed - covered:
            raise ValueError(f"verified licensing needs evidence for: {', '.join(sorted(missing))}")
        return self


class Hardware(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cpu_ok: bool = False
    apple_silicon_ok: bool = False
    min_vram_gb: float | None = None
    min_ram_gb: float | None = None


class Artifact(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    url: HttpUrl
    sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    size_mb: float | None = None


class EngineManifest(BaseModel):
    """Schema for ``models/registry/<id>.yaml``."""

    model_config = ConfigDict(extra="forbid")

    schema_version: int = 1
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]*$")
    name: str
    version: str
    homepage: HttpUrl | None = None
    capabilities: list[Capability] = Field(min_length=1)
    features: list[Feature] = Field(default_factory=list)
    languages: list[str] = Field(default_factory=list, description="BCP-47 codes, or ['*']")
    runtime: Runtime
    licensing: Licensing
    hardware: Hardware = Field(default_factory=Hardware)
    latency_ms_first_chunk: int | None = None
    settings_schema: dict[str, Any] = Field(
        default_factory=lambda: {"type": "object", "properties": {}},
        description="JSON Schema for user-tunable settings; the UI renders controls from it",
    )
    artifacts: list[Artifact] = Field(default_factory=list)
    adapter: str = Field(description="Python import path of the adapter, 'module:Class'")

    @field_validator("settings_schema")
    @classmethod
    def _object_schema(cls, v: dict[str, Any]) -> dict[str, Any]:
        if v.get("type") != "object":
            raise ValueError("settings_schema must be a JSON Schema of type 'object'")
        return v

    @property
    def commercially_usable(self) -> bool:
        weights_ok = self.licensing.weights is None or self.licensing.weights.commercial_use
        return self.licensing.code.commercial_use and weights_ok
