# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from swar import AsyncSwar, Swar, SwarError, WebhookVerificationError, verify_webhook


def client(handler, **kwargs) -> Swar:
    return Swar(
        api_key="swar_sk_py",
        base_url="https://swar.example.com/",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
        **kwargs,
    )


def test_speech_sends_json_and_key_and_returns_metadata(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            content=b"RIFFaudio",
            headers={
                "content-type": "audio/wav",
                "x-swar-sample-rate": "24000",
                "x-swar-history-item-id": "h1",
            },
        )

    speech = client(handler).speech.create(input="Hello", response_format="wav", store=False)
    assert speech.content == b"RIFFaudio"
    assert speech.content_type == "audio/wav"
    assert speech.sample_rate == 24000
    assert speech.history_item_id == "h1"
    speech.write_to(tmp_path / "a.wav")
    assert (tmp_path / "a.wav").read_bytes() == b"RIFFaudio"

    request = seen[0]
    assert str(request.url) == "https://swar.example.com/v1/audio/speech"
    assert request.headers["authorization"] == "Bearer swar_sk_py"
    assert json.loads(request.content) == {
        "model": "tts-1",
        "voice": "af_heart",
        "input": "Hello",
        "response_format": "wav",
        "store": False,
    }


def test_speech_iter_bytes_streams() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"abcdef")

    chunks = list(client(handler).speech.iter_bytes(input="Hi"))
    assert b"".join(chunks) == b"abcdef"


def test_transcription_multipart_fields_precede_file(tmp_path: Path) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"text": "hello"})

    audio = tmp_path / "clip.wav"
    audio.write_bytes(b"RIFFdata")
    result = client(handler).transcriptions.create(
        file=audio, language="en", keyterms=["Swar", "Bharat"]
    )
    assert result == {"text": "hello"}
    body = seen[0].content
    assert body.index(b'name="keyterms[]"') < body.index(b'name="file"; filename="clip.wav"')
    assert body.count(b'name="keyterms[]"') == 2
    assert b'name="response_format"\r\n\r\njson' in body


def test_transcription_text_formats() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="WEBVTT\n")

    swar = client(handler)
    assert swar.transcriptions.text(file=b"x", response_format="vtt") == "WEBVTT\n"
    with pytest.raises(ValueError):
        swar.transcriptions.text(file=b"x", response_format="docx")


def test_pagination_and_query() -> None:
    pages = {
        None: {"data": [{"id": "a"}, {"id": "b"}], "next_cursor": "c1"},
        "c1": {"data": [{"id": "c"}], "next_cursor": None},
    }
    urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        urls.append(str(request.url))
        return httpx.Response(200, json=pages[request.url.params.get("cursor")])

    ids = [item["id"] for item in client(handler).history.iterate(limit=2)]
    assert ids == ["a", "b", "c"]
    assert urls == [
        "https://swar.example.com/v1/history?limit=2",
        "https://swar.example.com/v1/history?limit=2&cursor=c1",
    ]


def test_problem_details_become_swar_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            json={
                "type": "https://swar.dev/problems/forbidden",
                "title": "Forbidden",
                "status": 403,
                "detail": "missing scope: usage",
            },
        )

    with pytest.raises(SwarError) as info:
        client(handler).usage.summary()
    assert info.value.status == 403
    assert info.value.detail == "missing scope: usage"
    assert str(info.value) == "Forbidden: missing scope: usage"


def test_network_errors_have_status_zero() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    with pytest.raises(SwarError) as info:
        client(handler).whoami()
    assert info.value.status == 0


def test_environment_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SWAR_API_KEY", "swar_sk_env")
    monkeypatch.setenv("SWAR_BASE_URL", "http://env.example:9000/")
    swar = Swar()
    assert swar.settings.base_url == "http://env.example:9000"
    assert swar.settings.headers["authorization"] == "Bearer swar_sk_env"
    assert swar.settings.ws_url(swar.settings.base_url, "/v1/x") == "ws://env.example:9000/v1/x"
    swar.close()


async def test_async_client() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/voices":
            assert request.url.params["language"] == "hi"
            return httpx.Response(200, json={"voices": [{"voice_id": "hf_alpha"}]})
        return httpx.Response(200, content=b"audio")

    async with AsyncSwar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    ) as swar:
        voices = await swar.voices.list(language="hi")
        assert voices["voices"][0]["voice_id"] == "hf_alpha"
        speech = await swar.speech.create(input="hi")
        assert speech.content == b"audio"
        chunks = [c async for c in swar.speech.iter_bytes(input="hi")]
        assert b"".join(chunks) == b"audio"


def test_speech_sends_pronunciation_dictionaries() -> None:
    seen: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, content=b"RIFF", headers={"content-type": "audio/wav"})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    swar.speech.create(
        input="Swar", pronunciation_dictionaries=["d1", "d2"], effects={"filter": "radio"}
    )
    assert seen[0]["pronunciation_dictionaries"] == ["d1", "d2"]
    assert seen[0]["effects"] == {"filter": "radio"}


def test_transcription_sends_entity_options() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.read())
        return httpx.Response(200, json={"text": "call [PHONE]", "entities": []})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    out = swar.transcriptions.create(file=b"RIFF", entity_detection=["phone", "email"], redact=True)
    assert out["text"] == "call [PHONE]"
    assert b'name="entity_detection"\r\n\r\nphone,email' in seen[0]
    assert b'name="redact"\r\n\r\ntrue' in seen[0]
    swar.transcriptions.verbose(file=b"RIFF", diarize=True, num_speakers=3)
    assert b'name="diarize"\r\n\r\ntrue' in seen[1]
    assert b'name="num_speakers"\r\n\r\n3' in seen[1]
    swar.transcriptions.text(file=b"RIFF", tag_audio_events=True)
    assert b'name="tag_audio_events"\r\n\r\ntrue' in seen[2]


def test_alignment() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/forced-alignment"
        seen.append(request.read())
        return httpx.Response(200, json={"words": [], "characters": [], "loss": 0})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert swar.alignment.create(file=b"RIFF", text="hello")["loss"] == 0
    assert b'name="text"\r\n\r\nhello' in seen[0]


def test_speech_with_timestamps() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/audio/speech/with-timestamps"
        assert json.loads(request.content)["input"] == "Hi"
        return httpx.Response(200, json={"audio_base64": "UklGRg==", "timing_source": "engine"})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert swar.speech.with_timestamps(input="Hi")["timing_source"] == "engine"


def test_translations() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/audio/translations"
        seen.append(request.read())
        return httpx.Response(200, json={"text": "Hello"})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert swar.translations.create(file=b"RIFF")["text"] == "Hello"
    assert b'name="language"' not in seen[0]


def test_redact_audio() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/audio/redact"
        seen.append(request.read())
        return httpx.Response(200, content=b"RIFF", headers={"content-type": "audio/wav"})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    out = swar.audio.redact(file=b"RIFF", entity_detection=["phone"], response_format="wav")
    assert out.content == b"RIFF" and out.content_type == "audio/wav"
    assert b'name="entity_detection"\r\n\r\nphone' in seen[0]
    assert b'name="mode"\r\n\r\nbeep' in seen[0]


def test_isolate_audio() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/audio/isolation"
        seen.append(request.read())
        return httpx.Response(200, content=b"CLEAN", headers={"content-type": "audio/mpeg"})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    out = swar.audio.isolate(file=b"RIFF", attenuation_limit_db=12)
    assert out.content == b"CLEAN" and out.content_type == "audio/mpeg"
    assert b'name="attenuation_limit_db"\r\n\r\n12' in seen[0]
    assert b'name="response_format"\r\n\r\nmp3' in seen[0]


def test_detect_watermark() -> None:
    seen: list[bytes] = []
    result = {
        "available": True,
        "watermarked": True,
        "probability": 0.98,
        "message": "5357",
        "own_message": True,
        "duration": 4.2,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/detect"
        seen.append(request.read())
        return httpx.Response(200, json=result)

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    found = swar.audio.detect(file=b"RIFF", filename="a.wav")
    assert found["watermarked"] and found["message"] == "5357"
    assert b'filename="a.wav"' in seen[0]


def test_audit_log() -> None:
    seen: list[httpx.URL] = []
    event = {"id": "e1", "action": "api_key.created", "created_at": "2026-12-05T00:00:00Z"}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url)
        if request.url.path == "/v1/audit-log/export":
            return httpx.Response(200, content=b'{"id":"e1"}\n')
        cursor = request.url.params.get("cursor")
        page = {"data": [event], "next_cursor": None if cursor else "c2"}
        return httpx.Response(200, json=page)

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    events = list(swar.audit_log.iterate(action="api_key.created", from_="2026-12-01T00:00:00Z"))
    assert len(events) == 2
    assert seen[0].params["action"] == "api_key.created"
    assert seen[0].params["from"] == "2026-12-01T00:00:00Z"
    assert seen[1].params["cursor"] == "c2"
    assert swar.audit_log.export(format="csv") == b'{"id":"e1"}\n'
    assert seen[-1].params["format"] == "csv"


def test_single_use_token() -> None:
    seen: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/single-use-tokens"
        seen.append(json.loads(request.content))
        return httpx.Response(201, json={"token": "swar_st_x", "type": "realtime_transcription"})

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert swar.single_use_token("realtime_transcription", ttl_seconds=60)["token"] == "swar_st_x"
    assert seen == [{"type": "realtime_transcription", "ttl_seconds": 60}]


def test_limits() -> None:
    body = {"requests_per_minute": 600, "concurrency": 8, "quotas": {}}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/limits"
        return httpx.Response(200, json=body)

    swar = Swar(
        api_key="k",
        base_url="http://x",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    assert swar.limits() == body


def test_webhooks_resource() -> None:
    seen: list[tuple[str, str, dict[str, object] | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        seen.append((request.method, request.url.raw_path.decode().split("?")[0], body))
        if request.url.path.endswith("/rotate-secret"):
            return httpx.Response(200, json={"secret": "whsec_new"})
        if request.method == "DELETE":
            return httpx.Response(204)
        return httpx.Response(201, json={"id": "wh_1", "secret": "whsec_x"})

    sdk = client(handler)
    created = sdk.webhooks.create("https://example.com/h", ["audit.*"], description="SIEM")
    assert created["secret"] == "whsec_x"
    assert sdk.webhooks.rotate_secret("wh_1") == "whsec_new"
    sdk.webhooks.update("wh_1", enabled=False)
    sdk.webhooks.deliveries("wh_1", status="failed", limit=5)
    sdk.webhooks.retry("wh_1", "whd/2")
    sdk.webhooks.delete("wh_1")
    assert seen[0] == (
        "POST",
        "/v1/webhooks",
        {"url": "https://example.com/h", "events": ["audit.*"], "description": "SIEM"},
    )
    assert seen[2] == ("PATCH", "/v1/webhooks/wh_1", {"enabled": False})
    assert seen[3][1] == "/v1/webhooks/wh_1/deliveries"
    assert seen[4][1] == "/v1/webhooks/wh_1/deliveries/whd%2F2/retry"
    assert seen[5][0] == "DELETE"


def test_verify_webhook() -> None:
    # Reference vector from the Standard Webhooks test suite.
    secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
    body = '{"test": 2432232314}'
    headers = {
        "Webhook-Id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
        "Webhook-Timestamp": "1614265330",
        "Webhook-Signature": "v1,bogus v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    }
    assert verify_webhook(secret, headers, body, now=1614265330) == {"test": 2432232314}
    with pytest.raises(WebhookVerificationError):
        verify_webhook(secret, headers, body + " ", now=1614265330)
    with pytest.raises(WebhookVerificationError, match="window"):
        verify_webhook(secret, headers, body, now=1614265330 + 600)
