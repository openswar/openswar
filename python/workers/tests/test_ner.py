# SPDX-License-Identifier: AGPL-3.0-or-later
"""Names and addresses with GLiNER. The model tests need the files from tools/export_gliner.py
(in $SWAR_MODELS_DIR/gliner-pii or ~/.cache/swar/models/gliner-pii) and are skipped without them."""

import os
from pathlib import Path

import grpc
import pytest
from swar_engine_sdk import Registry
from swar_worker import ner
from swar_worker._proto import inference_pb2 as pb
from swar_worker._proto import inference_pb2_grpc as pb_grpc
from swar_worker.engines import EngineManager
from swar_worker.ner import EntityRecognizer, load
from swar_worker.server import build_server

REPO = Path(__file__).resolve().parents[3]
MODELS = Path(os.environ.get("SWAR_MODELS_DIR", Path.home() / ".cache" / "swar" / "models")) / (
    "gliner-pii"
)
needs_model = pytest.mark.skipif(
    not EntityRecognizer.available(MODELS), reason="GLiNER model not exported"
)


@pytest.fixture(scope="module")
def recognizer() -> EntityRecognizer:
    return EntityRecognizer(MODELS)


def test_load_modes(tmp_path: Path) -> None:
    assert load(tmp_path, "off") is None
    assert load(tmp_path, "auto") is None
    with pytest.raises(SystemExit):
        load(tmp_path, "on")


def test_windows_overlap_and_keep_each_entity_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """Long text is scored in overlapping windows; spans are mapped back to characters."""
    monkeypatch.setattr(ner, "WINDOW_WORDS", 4)
    monkeypatch.setattr(ner, "OVERLAP_WORDS", 2)
    r = EntityRecognizer.__new__(EntityRecognizer)
    seen: list[list[str]] = []

    def score(words: list[str], labels: list[str], threshold: float):  # type: ignore[no-untyped-def]
        seen.append(words)
        # "Asha Rao" wherever it appears whole, plus a weaker overlapping guess.
        out = []
        for i in range(len(words) - 1):
            if words[i : i + 2] == ["Asha", "Rao"]:
                out.append((0.9, i, i + 1, "person"))
                out.append((0.6, i + 1, i + 1, "address"))
        return out

    r._score = score  # type: ignore[method-assign]
    text = "we met  Asha Rao, then left"
    found = r.detect(text, ["person", "address", "person"])
    assert len(seen) > 1 and all(len(w) <= 4 for w in seen)
    assert [(f.label, text[f.start : f.end]) for f in found] == [("person", "Asha Rao")]
    assert r.detect("", ["person"]) == [] and r.detect("text", []) == []


@needs_model
def test_finds_names_and_addresses(recognizer: EntityRecognizer) -> None:
    text = "my name is ankit gupta and I live at flat 4 b, sector 21, gurgaon, haryana 122001."
    found = [
        (f.label, text[f.start : f.end]) for f in recognizer.detect(text, ["person", "address"])
    ]
    assert ("person", "ankit gupta") in found
    assert any(label == "address" and "gurgaon" in span for label, span in found)
    assert recognizer.detect("The meeting is at three.", ["person", "address"]) == []


SENTENCES = [
    "The quarterly numbers looked fine.",
    "Hiring is slower than planned this year.",
    "Budgets for the next cycle are due on Friday.",
    "The office move was pushed to spring.",
    "Support tickets dropped after the release.",
    "We agreed to review the roadmap next month.",
    "Latency improved once the cache was warmed.",
    "Two customers asked about on-premise installs.",
]


@needs_model
def test_long_text(recognizer: EntityRecognizer) -> None:
    # Over 400 words, so several overlapping windows.
    text = " ".join(SENTENCES * 8) + " Then Arjun Mehta joined."
    assert len(text.split()) > 2 * ner.WINDOW_WORDS
    found = {text[f.start : f.end]: f.score for f in recognizer.detect(text, ["person", "address"])}
    assert found.pop("Arjun Mehta") > 0.95
    # Repetitive text tempts the model into weak false positives ("Two customers"); real
    # names score near 1, which is why the threshold stays low for redaction (recall first).
    assert all(score < 0.9 for score in found.values()), found


def test_pronouns_are_not_people(monkeypatch: pytest.MonkeyPatch) -> None:
    r = EntityRecognizer.__new__(EntityRecognizer)
    monkeypatch.setattr(
        r, "_score", lambda words, labels, threshold: [(0.7, 0, 0, "person"), (0.9, 2, 2, "person")]
    )
    text = "We met Asha"
    assert [text[f.start : f.end] for f in r.detect(text, ["person"])] == ["Asha"]


async def test_rpc_without_model_says_so(tmp_path: Path) -> None:
    engines = EngineManager(Registry.from_dir(REPO / "models" / "registry"), tmp_path, [])
    server, port = build_server(engines, "127.0.0.1:0", None, None)
    await server.start()
    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        res = await pb_grpc.InferenceStub(channel).RecognizeEntities(
            pb.RecognizeEntitiesRequest(text="Asha Rao", labels=["person"])
        )
        assert res.available is False and len(res.entities) == 0
    await server.stop(None)


@needs_model
async def test_rpc_finds_entities(tmp_path: Path, recognizer: EntityRecognizer) -> None:
    engines = EngineManager(Registry.from_dir(REPO / "models" / "registry"), tmp_path, [])
    server, port = build_server(engines, "127.0.0.1:0", None, recognizer)
    await server.start()
    async with grpc.aio.insecure_channel(f"127.0.0.1:{port}") as channel:
        text = "Please call Priya Sharma tomorrow."
        res = await pb_grpc.InferenceStub(channel).RecognizeEntities(
            pb.RecognizeEntitiesRequest(text=text, labels=["person"])
        )
        assert res.available
        assert [(e.label, text[e.start : e.end]) for e in res.entities] == [
            ("person", "Priya Sharma")
        ]
    await server.stop(None)
