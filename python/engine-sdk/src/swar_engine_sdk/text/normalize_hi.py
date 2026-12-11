# SPDX-License-Identifier: Apache-2.0
"""Hindi: spells out symbols and units the Hindi voices misread. Digits stay digits, which
the engines already read well in Hindi (including lakh/crore grouping)."""

from __future__ import annotations

import re
from collections.abc import Callable

_MONTHS = [
    "जनवरी",
    "फ़रवरी",
    "मार्च",
    "अप्रैल",
    "मई",
    "जून",
    "जुलाई",
    "अगस्त",
    "सितंबर",
    "अक्टूबर",
    "नवंबर",
    "दिसंबर",
]
_CURRENCY = {"₹": "रुपये", "rs": "रुपये", "inr": "रुपये", "$": "डॉलर", "€": "यूरो", "£": "पाउंड"}
_SCALES = {"k": "हज़ार", "lakh": "लाख", "lakhs": "लाख", "crore": "करोड़", "crores": "करोड़"}
_UNITS = {
    "km/h": "किलोमीटर प्रति घंटा",
    "kmph": "किलोमीटर प्रति घंटा",
    "km": "किलोमीटर",
    "m": "मीटर",
    "cm": "सेंटीमीटर",
    "mm": "मिलीमीटर",
    "kg": "किलोग्राम",
    "g": "ग्राम",
    "mg": "मिलीग्राम",
    "ml": "मिलीलीटर",
    "mL": "मिलीलीटर",
    "KB": "केबी",
    "MB": "एमबी",
    "GB": "जीबी",
    "TB": "टीबी",
}
_ABBREVIATIONS = {"Dr.": "डॉक्टर", "डॉ.": "डॉक्टर", "Mr.": "मिस्टर", "Mrs.": "मिसेज़"}
_NUM = r"\d[\d,]*(?:\.\d+)?"  # \d includes Devanagari digits


def _clock(m: re.Match[str]) -> str:
    hour, minute = int(m.group("h")), int(m.group("m"))
    if hour > 23 or minute > 59:
        return m.group(0)
    if minute == 30 and hour in (1, 13):
        words = "डेढ़"
    elif minute == 30 and hour in (2, 14):
        words = "ढाई"
    elif minute == 30:
        words = f"साढ़े {hour}"
    elif minute == 15:
        words = f"सवा {hour}"
    elif minute == 45:
        words = f"पौने {hour % 12 + 1 if hour != 12 else 1}"
    elif minute == 0:
        words = str(hour)
    else:
        words = f"{hour} बजकर {minute} मिनट"
    # "3:20 बजे" → "3 बजकर 20 मिनट"; "3:30" and "3:30 बजे" → "साढ़े 3 बजे".
    return words if "मिनट" in words else f"{words} बजे"


def _currency(m: re.Match[str]) -> str:
    key = (m.group("sym") or m.group("code") or "").lower().rstrip(".")
    scale = _SCALES.get((m.group("scale") or "").lower(), "")
    return " ".join(p for p in (m.group("amount"), scale, _CURRENCY[key]) if p)


def _iso_date(m: re.Match[str]) -> str:
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return m.group(0)
    return f"{d} {_MONTHS[mo - 1]} {y}"


def _temperature(m: re.Match[str]) -> str:
    scale = {"C": " सेल्सियस", "F": " फ़ारेनहाइट"}.get(m.group("s") or "", "")
    amount = m.group("amount")
    sign = "माइनस " if amount.startswith("-") else ""
    return f"{sign}{amount.lstrip('-')} डिग्री{scale}"


_RULES: list[tuple[re.Pattern[str], str | Callable[[re.Match[str]], str]]] = [
    (re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b"), _iso_date),
    (
        re.compile(r"(?<![\d:])(?P<h>\d{1,2}):(?P<m>\d{2})(?!:?\d)(?:\s*बजे)?"),
        _clock,
    ),
    (
        re.compile(
            rf"(?:(?P<sym>[₹$€£])|\b(?P<code>Rs\.?|INR)\s?)\s?(?P<amount>{_NUM})"
            r"(?:\s?(?P<scale>k|lakhs?|crores?)\b)?",
            re.IGNORECASE,
        ),
        _currency,
    ),
    (re.compile(rf"(?P<amount>-?{_NUM})\s?°\s?(?P<s>[CF])?(?![A-Za-z])"), _temperature),
    (re.compile(rf"({_NUM})\s?%"), r"\1 प्रतिशत"),
    (
        re.compile(
            rf"({_NUM})\s?("
            + "|".join(sorted((re.escape(u) for u in _UNITS), key=len, reverse=True))
            + r")(?![\w/])"
        ),
        lambda m: f"{m.group(1)} {_UNITS[m.group(2)]}",
    ),
    (re.compile(r"\s&\s"), " और "),
]
_ABBREVIATION = re.compile(
    r"(?<![\w.])(" + "|".join(re.escape(a) for a in _ABBREVIATIONS) + r")(?=\s|$)"
)


def normalize_hindi(text: str) -> str:
    text = _ABBREVIATION.sub(lambda m: _ABBREVIATIONS[m.group(1)], text)
    for pattern, repl in _RULES:
        text = pattern.sub(repl, text)
    return text
