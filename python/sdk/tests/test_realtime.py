# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import base64
import json
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager

import pytest
from swar import Swar, SwarError
from websockets.sync.server import ServerConnection, serve


@contextmanager
def ws_server(handler: Callable[[ServerConnection], None]) -> Iterator[str]:
    with serve(handler, "127.0.0.1", 0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        host, port = server.socket.getsockname()[:2]
        try:
            yield f"http://{host}:{port}"
        finally:
            server.shutdown()
            thread.join()


def test_speech_stream_round_trip() -> None:
    received: list[object] = []

    def handler(ws: ServerConnection) -> None:
        received.append(ws.request.headers.get("authorization") if ws.request else None)
        received.append(ws.request.path if ws.request else None)
        for message in ws:
            event = json.loads(message)
            received.append(event)
            if event["type"] == "session.close":
                ws.send(
                    json.dumps(
                        {
                            "type": "audio.delta",
                            "seq": 0,
                            "audio": base64.b64encode(b"\x01\x02").decode(),
                        }
                    )
                )
                ws.send(
                    json.dumps(
                        {
                            "type": "audio.delta",
                            "seq": 1,
                            "audio": base64.b64encode(b"\x03").decode(),
                        }
                    )
                )
                ws.send(
                    json.dumps(
                        {"type": "session.closed", "usage": {"characters": 6, "audio_seconds": 0.1}}
                    )
                )
                ws.close()
                return

    with ws_server(handler) as url:
        swar = Swar(api_key="swar_sk_rt", base_url=url)
        with swar.speech.stream(voice="af_heart", format="pcm_s16le") as session:
            session.append("Hello.")
            session.close()
            audio = b"".join(session.audio())
    assert audio == b"\x01\x02\x03"
    assert received[0] == "Bearer swar_sk_rt"
    assert received[1] == "/v1/audio/speech/stream"
    assert received[2:] == [
        {"type": "session.update", "voice": "af_heart", "format": "pcm_s16le"},
        {"type": "text.append", "text": "Hello."},
        {"type": "session.close"},
    ]


def test_transcription_stream_binary_and_events() -> None:
    frames: list[object] = []

    def handler(ws: ServerConnection) -> None:
        for message in ws:
            frames.append(message)
            if isinstance(message, str) and json.loads(message)["type"] == "audio.commit":
                ws.send(
                    json.dumps({"type": "transcript.partial", "utterance_id": "u1", "text": "hel"})
                )
                ws.send(
                    json.dumps(
                        {
                            "type": "transcript.final",
                            "utterance_id": "u1",
                            "text": "hello",
                            "start": 0,
                            "end": 1,
                        }
                    )
                )
                ws.close()
                return

    with ws_server(handler) as url:
        swar = Swar(base_url="http://unused", realtime_url=url)
        with swar.transcriptions.stream(sample_rate=16000, vad={"enabled": False}) as session:
            session.send(b"\x00\x01" * 160)
            session.commit()
            final = session.next("transcript.final")
            assert final is not None and final["text"] == "hello"
            assert session.next() is None
    assert json.loads(frames[0]) == {
        "type": "session.update",
        "sample_rate": 16000,
        "vad": {"enabled": False},
    }
    assert frames[1] == b"\x00\x01" * 160


def test_abnormal_close_raises() -> None:
    def handler(ws: ServerConnection) -> None:
        ws.recv()
        ws.close(1008, "missing scope: audio")

    with (
        ws_server(handler) as url,
        Swar(base_url=url).transcriptions.stream() as session,
        pytest.raises(SwarError) as info,
    ):
        session.next()
    assert info.value.status == 1008
    assert info.value.detail == "missing scope: audio"


def test_rejected_upgrade_raises() -> None:
    from websockets.datastructures import Headers
    from websockets.http11 import Response

    def reject(connection, request):  # type: ignore[no-untyped-def]
        return Response(
            401,
            "Unauthorized",
            Headers({"content-type": "application/problem+json"}),
            b'{"detail":"invalid API key"}',
        )

    with serve(lambda ws: None, "127.0.0.1", 0, process_request=reject) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        host, port = server.socket.getsockname()[:2]
        try:
            with (
                pytest.raises(SwarError) as info,
                Swar(base_url=f"http://{host}:{port}").speech.stream(voice="x"),
            ):
                pass
        finally:
            server.shutdown()
            thread.join()
    assert info.value.status == 401
    assert info.value.detail == "invalid API key"
