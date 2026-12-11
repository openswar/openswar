# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import pytest
from swar_engine_sdk.text import (
    cardinal,
    indian,
    normalize_english,
    normalize_hindi,
    ordinal,
    prepare,
    process_tags,
    year,
)


@pytest.mark.parametrize(
    ("n", "words"),
    [
        (0, "zero"),
        (15, "fifteen"),
        (42, "forty-two"),
        (100, "one hundred"),
        (1001, "one thousand one"),
        (1_234_567, "one million two hundred thirty-four thousand five hundred sixty-seven"),
        (-7, "minus seven"),
    ],
)
def test_cardinal(n: int, words: str) -> None:
    assert cardinal(n) == words


def test_ordinal_year_indian() -> None:
    assert [ordinal(n) for n in (1, 2, 3, 12, 20, 21, 100)] == [
        "first", "second", "third", "twelfth", "twentieth", "twenty-first", "one hundredth",
    ]  # fmt: skip
    assert [year(n) for n in (2026, 1905, 2005, 1900, 2000)] == [
        "twenty twenty-six", "nineteen oh five", "two thousand five", "nineteen hundred",
        "two thousand",
    ]  # fmt: skip
    assert indian(150_000) == "one lakh fifty thousand"
    assert (
        indian(12_345_678)
        == "one crore twenty-three lakh forty-five thousand six hundred seventy-eight"
    )


@pytest.mark.parametrize(
    ("text", "spoken"),
    [
        ("$5.50", "five dollars and fifty cents"),
        ("$1", "one dollar"),
        ("€12", "twelve euros"),
        ("$5M raised", "five million dollars raised"),
        ("₹1,50,000", "one lakh fifty thousand rupees"),
        ("Rs. 500", "five hundred rupees"),
        ("50% off", "fifty percent off"),
        ("3:30 pm", "three thirty PM"),
        ("9:05 a.m.", "nine oh five AM"),
        ("at 14:00", "at fourteen hundred"),
        ("at 3:00", "at three o'clock"),
        ("2026-12-04", "December fourth, twenty twenty-six"),
        ("Dr. Rao", "Doctor Rao"),
        ("1st place", "first place"),
        ("25°C", "twenty-five degrees Celsius"),
        ("-5°F", "minus five degrees Fahrenheit"),
        ("10 km", "ten kilometers"),
        ("1 kg", "one kilogram"),
        ("5 GB", "five gigabytes"),
        ("555-0134", "five five five, zero one three four"),
        ("1/2 cup", "one half cup"),
        ("3/4", "three quarters"),
        ("pages 10-20", "pages 10 to 20"),
        ("1,234 people", "one thousand two hundred thirty-four people"),
        ("pi is 3.14", "pi is three point one four"),
        ("salt & pepper", "salt and pepper"),
    ],
)
def test_normalize_english(text: str, spoken: str) -> None:
    assert normalize_english(text) == spoken


@pytest.mark.parametrize(
    "text",
    ["4G network", "version 1.2.3", "12/04/2026", "born in 1999", "room 101", "A&B"],
)
def test_leaves_ambiguous_forms_alone(text: str) -> None:
    assert normalize_english(text) == text


def test_tags_removed_for_engines_without_them() -> None:
    out = process_tags("Wait [pause] what? [sighs] Fine [softly] then. [1]", supported=False)
    assert out.text == "Wait, what? Fine then. [1]"
    assert out.tags == ("pause", "sighs", "softly")
    assert process_tags("Done. [long pause] Next", supported=False).text == "Done. Next"


def test_tags_canonicalized_for_engines_with_them() -> None:
    out = process_tags("Hi [Whispering] there [LAUGHS]", supported=True)
    assert out.text == "Hi [whispers] there [laughs]"


def test_prepare_picks_rules_by_language() -> None:
    assert (
        prepare("कीमत ₹500 है [sighs]", language=None, audio_tags=False, normalize=True)
        == "कीमत 500 रुपये है"
    )
    assert prepare("$5", language="hi", audio_tags=False, normalize=True) == "5 डॉलर"
    assert prepare("$5", language="ja", audio_tags=False, normalize=True) == "$5"
    assert prepare("$5", language="en-IN", audio_tags=False, normalize=True) == "five dollars"
    assert prepare("$5", language=None, audio_tags=False, normalize=False) == "$5"


@pytest.mark.parametrize(
    ("text", "spoken"),
    [
        ("₹1,50,000", "1,50,000 रुपये"),
        ("Rs. 5 lakh", "5 लाख रुपये"),
        ("50% छूट", "50 प्रतिशत छूट"),
        ("3:30 बजे", "साढ़े 3 बजे"),
        ("1:30", "डेढ़ बजे"),
        ("2:30", "ढाई बजे"),
        ("4:15", "सवा 4 बजे"),
        ("4:45", "पौने 5 बजे"),
        ("9:20 बजे", "9 बजकर 20 मिनट"),
        ("6:00 बजे", "6 बजे"),
        ("25°C", "25 डिग्री सेल्सियस"),
        ("10 km", "10 किलोमीटर"),
        ("2026-08-15", "15 अगस्त 2026"),
        ("डॉ. शर्मा", "डॉक्टर शर्मा"),
    ],
)
def test_normalize_hindi(text: str, spoken: str) -> None:
    assert normalize_hindi(text) == spoken
