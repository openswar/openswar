from google.protobuf.internal import containers as _containers
from google.protobuf.internal import enum_type_wrapper as _enum_type_wrapper
from google.protobuf import descriptor as _descriptor
from google.protobuf import message as _message
from collections.abc import Iterable as _Iterable, Mapping as _Mapping
from typing import ClassVar as _ClassVar, Optional as _Optional, Union as _Union

DESCRIPTOR: _descriptor.FileDescriptor

class AudioFormat(int, metaclass=_enum_type_wrapper.EnumTypeWrapper):
    __slots__ = ()
    AUDIO_FORMAT_UNSPECIFIED: _ClassVar[AudioFormat]
    AUDIO_FORMAT_WAV: _ClassVar[AudioFormat]
    AUDIO_FORMAT_PCM_S16LE: _ClassVar[AudioFormat]
    AUDIO_FORMAT_MP3: _ClassVar[AudioFormat]
    AUDIO_FORMAT_FLAC: _ClassVar[AudioFormat]
    AUDIO_FORMAT_OPUS: _ClassVar[AudioFormat]
    AUDIO_FORMAT_AAC: _ClassVar[AudioFormat]
    AUDIO_FORMAT_M4A: _ClassVar[AudioFormat]
    AUDIO_FORMAT_ULAW: _ClassVar[AudioFormat]
AUDIO_FORMAT_UNSPECIFIED: AudioFormat
AUDIO_FORMAT_WAV: AudioFormat
AUDIO_FORMAT_PCM_S16LE: AudioFormat
AUDIO_FORMAT_MP3: AudioFormat
AUDIO_FORMAT_FLAC: AudioFormat
AUDIO_FORMAT_OPUS: AudioFormat
AUDIO_FORMAT_AAC: AudioFormat
AUDIO_FORMAT_M4A: AudioFormat
AUDIO_FORMAT_ULAW: AudioFormat

class ListEnginesRequest(_message.Message):
    __slots__ = ()
    def __init__(self) -> None: ...

class EngineInfo(_message.Message):
    __slots__ = ("id", "name", "capabilities", "features", "languages", "code_license", "weights_license", "commercially_usable", "loaded", "settings_schema_json")
    ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    CAPABILITIES_FIELD_NUMBER: _ClassVar[int]
    FEATURES_FIELD_NUMBER: _ClassVar[int]
    LANGUAGES_FIELD_NUMBER: _ClassVar[int]
    CODE_LICENSE_FIELD_NUMBER: _ClassVar[int]
    WEIGHTS_LICENSE_FIELD_NUMBER: _ClassVar[int]
    COMMERCIALLY_USABLE_FIELD_NUMBER: _ClassVar[int]
    LOADED_FIELD_NUMBER: _ClassVar[int]
    SETTINGS_SCHEMA_JSON_FIELD_NUMBER: _ClassVar[int]
    id: str
    name: str
    capabilities: _containers.RepeatedScalarFieldContainer[str]
    features: _containers.RepeatedScalarFieldContainer[str]
    languages: _containers.RepeatedScalarFieldContainer[str]
    code_license: str
    weights_license: str
    commercially_usable: bool
    loaded: bool
    settings_schema_json: str
    def __init__(self, id: _Optional[str] = ..., name: _Optional[str] = ..., capabilities: _Optional[_Iterable[str]] = ..., features: _Optional[_Iterable[str]] = ..., languages: _Optional[_Iterable[str]] = ..., code_license: _Optional[str] = ..., weights_license: _Optional[str] = ..., commercially_usable: _Optional[bool] = ..., loaded: _Optional[bool] = ..., settings_schema_json: _Optional[str] = ...) -> None: ...

class ListEnginesResponse(_message.Message):
    __slots__ = ("engines",)
    ENGINES_FIELD_NUMBER: _ClassVar[int]
    engines: _containers.RepeatedCompositeFieldContainer[EngineInfo]
    def __init__(self, engines: _Optional[_Iterable[_Union[EngineInfo, _Mapping]]] = ...) -> None: ...

class SynthesizeRequest(_message.Message):
    __slots__ = ("engine_id", "text", "voice_id", "language", "format", "settings_json", "sample_rate", "segments", "text_normalization", "effects_json")
    ENGINE_ID_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    VOICE_ID_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    FORMAT_FIELD_NUMBER: _ClassVar[int]
    SETTINGS_JSON_FIELD_NUMBER: _ClassVar[int]
    SAMPLE_RATE_FIELD_NUMBER: _ClassVar[int]
    SEGMENTS_FIELD_NUMBER: _ClassVar[int]
    TEXT_NORMALIZATION_FIELD_NUMBER: _ClassVar[int]
    EFFECTS_JSON_FIELD_NUMBER: _ClassVar[int]
    engine_id: str
    text: str
    voice_id: str
    language: str
    format: AudioFormat
    settings_json: str
    sample_rate: int
    segments: _containers.RepeatedCompositeFieldContainer[TextSegment]
    text_normalization: str
    effects_json: str
    def __init__(self, engine_id: _Optional[str] = ..., text: _Optional[str] = ..., voice_id: _Optional[str] = ..., language: _Optional[str] = ..., format: _Optional[_Union[AudioFormat, str]] = ..., settings_json: _Optional[str] = ..., sample_rate: _Optional[int] = ..., segments: _Optional[_Iterable[_Union[TextSegment, _Mapping]]] = ..., text_normalization: _Optional[str] = ..., effects_json: _Optional[str] = ...) -> None: ...

class TextSegment(_message.Message):
    __slots__ = ("text", "phonemes")
    TEXT_FIELD_NUMBER: _ClassVar[int]
    PHONEMES_FIELD_NUMBER: _ClassVar[int]
    text: str
    phonemes: str
    def __init__(self, text: _Optional[str] = ..., phonemes: _Optional[str] = ...) -> None: ...

class SynthesizeResponse(_message.Message):
    __slots__ = ("meta", "audio")
    META_FIELD_NUMBER: _ClassVar[int]
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    meta: AudioMeta
    audio: bytes
    def __init__(self, meta: _Optional[_Union[AudioMeta, _Mapping]] = ..., audio: _Optional[bytes] = ...) -> None: ...

class AudioMeta(_message.Message):
    __slots__ = ("sample_rate", "mime_type", "watermarked", "duration_s", "words")
    SAMPLE_RATE_FIELD_NUMBER: _ClassVar[int]
    MIME_TYPE_FIELD_NUMBER: _ClassVar[int]
    WATERMARKED_FIELD_NUMBER: _ClassVar[int]
    DURATION_S_FIELD_NUMBER: _ClassVar[int]
    WORDS_FIELD_NUMBER: _ClassVar[int]
    sample_rate: int
    mime_type: str
    watermarked: bool
    duration_s: float
    words: _containers.RepeatedCompositeFieldContainer[Word]
    def __init__(self, sample_rate: _Optional[int] = ..., mime_type: _Optional[str] = ..., watermarked: _Optional[bool] = ..., duration_s: _Optional[float] = ..., words: _Optional[_Iterable[_Union[Word, _Mapping]]] = ...) -> None: ...

class TranscribeRequest(_message.Message):
    __slots__ = ("engine_id", "audio", "language", "hotwords", "word_timestamps", "settings_json", "prompt", "task", "diarize", "num_speakers", "audio_events")
    ENGINE_ID_FIELD_NUMBER: _ClassVar[int]
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    HOTWORDS_FIELD_NUMBER: _ClassVar[int]
    WORD_TIMESTAMPS_FIELD_NUMBER: _ClassVar[int]
    SETTINGS_JSON_FIELD_NUMBER: _ClassVar[int]
    PROMPT_FIELD_NUMBER: _ClassVar[int]
    TASK_FIELD_NUMBER: _ClassVar[int]
    DIARIZE_FIELD_NUMBER: _ClassVar[int]
    NUM_SPEAKERS_FIELD_NUMBER: _ClassVar[int]
    AUDIO_EVENTS_FIELD_NUMBER: _ClassVar[int]
    engine_id: str
    audio: bytes
    language: str
    hotwords: _containers.RepeatedScalarFieldContainer[str]
    word_timestamps: bool
    settings_json: str
    prompt: str
    task: str
    diarize: bool
    num_speakers: int
    audio_events: bool
    def __init__(self, engine_id: _Optional[str] = ..., audio: _Optional[bytes] = ..., language: _Optional[str] = ..., hotwords: _Optional[_Iterable[str]] = ..., word_timestamps: _Optional[bool] = ..., settings_json: _Optional[str] = ..., prompt: _Optional[str] = ..., task: _Optional[str] = ..., diarize: _Optional[bool] = ..., num_speakers: _Optional[int] = ..., audio_events: _Optional[bool] = ...) -> None: ...

class AudioEvent(_message.Message):
    __slots__ = ("type", "start_s", "end_s", "confidence")
    TYPE_FIELD_NUMBER: _ClassVar[int]
    START_S_FIELD_NUMBER: _ClassVar[int]
    END_S_FIELD_NUMBER: _ClassVar[int]
    CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
    type: str
    start_s: float
    end_s: float
    confidence: float
    def __init__(self, type: _Optional[str] = ..., start_s: _Optional[float] = ..., end_s: _Optional[float] = ..., confidence: _Optional[float] = ...) -> None: ...

class Word(_message.Message):
    __slots__ = ("word", "start_s", "end_s", "confidence", "speaker")
    WORD_FIELD_NUMBER: _ClassVar[int]
    START_S_FIELD_NUMBER: _ClassVar[int]
    END_S_FIELD_NUMBER: _ClassVar[int]
    CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
    SPEAKER_FIELD_NUMBER: _ClassVar[int]
    word: str
    start_s: float
    end_s: float
    confidence: float
    speaker: str
    def __init__(self, word: _Optional[str] = ..., start_s: _Optional[float] = ..., end_s: _Optional[float] = ..., confidence: _Optional[float] = ..., speaker: _Optional[str] = ...) -> None: ...

class TranscribeResponse(_message.Message):
    __slots__ = ("text", "language", "duration_s", "words", "speakers", "events")
    TEXT_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    DURATION_S_FIELD_NUMBER: _ClassVar[int]
    WORDS_FIELD_NUMBER: _ClassVar[int]
    SPEAKERS_FIELD_NUMBER: _ClassVar[int]
    EVENTS_FIELD_NUMBER: _ClassVar[int]
    text: str
    language: str
    duration_s: float
    words: _containers.RepeatedCompositeFieldContainer[Word]
    speakers: int
    events: _containers.RepeatedCompositeFieldContainer[AudioEvent]
    def __init__(self, text: _Optional[str] = ..., language: _Optional[str] = ..., duration_s: _Optional[float] = ..., words: _Optional[_Iterable[_Union[Word, _Mapping]]] = ..., speakers: _Optional[int] = ..., events: _Optional[_Iterable[_Union[AudioEvent, _Mapping]]] = ...) -> None: ...

class ListVoicesRequest(_message.Message):
    __slots__ = ("engine_id",)
    ENGINE_ID_FIELD_NUMBER: _ClassVar[int]
    engine_id: str
    def __init__(self, engine_id: _Optional[str] = ...) -> None: ...

class Voice(_message.Message):
    __slots__ = ("id", "engine_id", "name", "language", "gender")
    ID_FIELD_NUMBER: _ClassVar[int]
    ENGINE_ID_FIELD_NUMBER: _ClassVar[int]
    NAME_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    GENDER_FIELD_NUMBER: _ClassVar[int]
    id: str
    engine_id: str
    name: str
    language: str
    gender: str
    def __init__(self, id: _Optional[str] = ..., engine_id: _Optional[str] = ..., name: _Optional[str] = ..., language: _Optional[str] = ..., gender: _Optional[str] = ...) -> None: ...

class ListVoicesResponse(_message.Message):
    __slots__ = ("voices",)
    VOICES_FIELD_NUMBER: _ClassVar[int]
    voices: _containers.RepeatedCompositeFieldContainer[Voice]
    def __init__(self, voices: _Optional[_Iterable[_Union[Voice, _Mapping]]] = ...) -> None: ...

class TimeSpan(_message.Message):
    __slots__ = ("start_s", "end_s")
    START_S_FIELD_NUMBER: _ClassVar[int]
    END_S_FIELD_NUMBER: _ClassVar[int]
    start_s: float
    end_s: float
    def __init__(self, start_s: _Optional[float] = ..., end_s: _Optional[float] = ...) -> None: ...

class MaskAudioRequest(_message.Message):
    __slots__ = ("audio", "spans", "format", "mode")
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    SPANS_FIELD_NUMBER: _ClassVar[int]
    FORMAT_FIELD_NUMBER: _ClassVar[int]
    MODE_FIELD_NUMBER: _ClassVar[int]
    audio: bytes
    spans: _containers.RepeatedCompositeFieldContainer[TimeSpan]
    format: AudioFormat
    mode: str
    def __init__(self, audio: _Optional[bytes] = ..., spans: _Optional[_Iterable[_Union[TimeSpan, _Mapping]]] = ..., format: _Optional[_Union[AudioFormat, str]] = ..., mode: _Optional[str] = ...) -> None: ...

class MaskAudioResponse(_message.Message):
    __slots__ = ("audio", "mime_type", "sample_rate", "duration_s")
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    MIME_TYPE_FIELD_NUMBER: _ClassVar[int]
    SAMPLE_RATE_FIELD_NUMBER: _ClassVar[int]
    DURATION_S_FIELD_NUMBER: _ClassVar[int]
    audio: bytes
    mime_type: str
    sample_rate: int
    duration_s: float
    def __init__(self, audio: _Optional[bytes] = ..., mime_type: _Optional[str] = ..., sample_rate: _Optional[int] = ..., duration_s: _Optional[float] = ...) -> None: ...

class DetectWatermarkRequest(_message.Message):
    __slots__ = ("audio",)
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    audio: bytes
    def __init__(self, audio: _Optional[bytes] = ...) -> None: ...

class DetectWatermarkResponse(_message.Message):
    __slots__ = ("available", "probability", "detected", "message", "own_message", "duration_s")
    AVAILABLE_FIELD_NUMBER: _ClassVar[int]
    PROBABILITY_FIELD_NUMBER: _ClassVar[int]
    DETECTED_FIELD_NUMBER: _ClassVar[int]
    MESSAGE_FIELD_NUMBER: _ClassVar[int]
    OWN_MESSAGE_FIELD_NUMBER: _ClassVar[int]
    DURATION_S_FIELD_NUMBER: _ClassVar[int]
    available: bool
    probability: float
    detected: bool
    message: str
    own_message: bool
    duration_s: float
    def __init__(self, available: _Optional[bool] = ..., probability: _Optional[float] = ..., detected: _Optional[bool] = ..., message: _Optional[str] = ..., own_message: _Optional[bool] = ..., duration_s: _Optional[float] = ...) -> None: ...

class DenoiseRequest(_message.Message):
    __slots__ = ("audio", "format", "engine_id", "settings_json")
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    FORMAT_FIELD_NUMBER: _ClassVar[int]
    ENGINE_ID_FIELD_NUMBER: _ClassVar[int]
    SETTINGS_JSON_FIELD_NUMBER: _ClassVar[int]
    audio: bytes
    format: AudioFormat
    engine_id: str
    settings_json: str
    def __init__(self, audio: _Optional[bytes] = ..., format: _Optional[_Union[AudioFormat, str]] = ..., engine_id: _Optional[str] = ..., settings_json: _Optional[str] = ...) -> None: ...

class DenoiseResponse(_message.Message):
    __slots__ = ("audio", "mime_type", "sample_rate", "duration_s", "engine_id")
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    MIME_TYPE_FIELD_NUMBER: _ClassVar[int]
    SAMPLE_RATE_FIELD_NUMBER: _ClassVar[int]
    DURATION_S_FIELD_NUMBER: _ClassVar[int]
    ENGINE_ID_FIELD_NUMBER: _ClassVar[int]
    audio: bytes
    mime_type: str
    sample_rate: int
    duration_s: float
    engine_id: str
    def __init__(self, audio: _Optional[bytes] = ..., mime_type: _Optional[str] = ..., sample_rate: _Optional[int] = ..., duration_s: _Optional[float] = ..., engine_id: _Optional[str] = ...) -> None: ...

class RecognizeEntitiesRequest(_message.Message):
    __slots__ = ("text", "labels", "threshold")
    TEXT_FIELD_NUMBER: _ClassVar[int]
    LABELS_FIELD_NUMBER: _ClassVar[int]
    THRESHOLD_FIELD_NUMBER: _ClassVar[int]
    text: str
    labels: _containers.RepeatedScalarFieldContainer[str]
    threshold: float
    def __init__(self, text: _Optional[str] = ..., labels: _Optional[_Iterable[str]] = ..., threshold: _Optional[float] = ...) -> None: ...

class RecognizedEntity(_message.Message):
    __slots__ = ("label", "start", "end", "score")
    LABEL_FIELD_NUMBER: _ClassVar[int]
    START_FIELD_NUMBER: _ClassVar[int]
    END_FIELD_NUMBER: _ClassVar[int]
    SCORE_FIELD_NUMBER: _ClassVar[int]
    label: str
    start: int
    end: int
    score: float
    def __init__(self, label: _Optional[str] = ..., start: _Optional[int] = ..., end: _Optional[int] = ..., score: _Optional[float] = ...) -> None: ...

class RecognizeEntitiesResponse(_message.Message):
    __slots__ = ("available", "entities")
    AVAILABLE_FIELD_NUMBER: _ClassVar[int]
    ENTITIES_FIELD_NUMBER: _ClassVar[int]
    available: bool
    entities: _containers.RepeatedCompositeFieldContainer[RecognizedEntity]
    def __init__(self, available: _Optional[bool] = ..., entities: _Optional[_Iterable[_Union[RecognizedEntity, _Mapping]]] = ...) -> None: ...

class PrepareAudioRequest(_message.Message):
    __slots__ = ("chunk",)
    CHUNK_FIELD_NUMBER: _ClassVar[int]
    chunk: bytes
    def __init__(self, chunk: _Optional[bytes] = ...) -> None: ...

class PrepareAudioResponse(_message.Message):
    __slots__ = ("audio", "mime_type", "duration_s")
    AUDIO_FIELD_NUMBER: _ClassVar[int]
    MIME_TYPE_FIELD_NUMBER: _ClassVar[int]
    DURATION_S_FIELD_NUMBER: _ClassVar[int]
    audio: bytes
    mime_type: str
    duration_s: float
    def __init__(self, audio: _Optional[bytes] = ..., mime_type: _Optional[str] = ..., duration_s: _Optional[float] = ...) -> None: ...
