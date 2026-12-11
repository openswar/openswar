# SPDX-License-Identifier: Apache-2.0
from swar_engine_sdk import VoicePreset
from swar_engines.kokoro import describe_voice


def test_describe_voice_decodes_language_and_gender() -> None:
    assert describe_voice("af_heart") == VoicePreset("af_heart", "Heart", "en-US", "female")
    assert describe_voice("bm_george") == VoicePreset("bm_george", "George", "en-GB", "male")
    assert describe_voice("hf_alpha").language == "hi"
    assert describe_voice("zm_yunxi").language == "zh"


def test_unknown_prefix_keeps_the_id() -> None:
    assert describe_voice("custom") == VoicePreset("custom", "custom", None, None)
