# SPDX-License-Identifier: Apache-2.0
# ruff: noqa: RUF001  (minus sign and en dash are matched on purpose)
"""Rewrites written forms that engines misread (currency, times, dates, units, symbols) as words.

English only. Plain integers are left to the engine, which reads them well.
"""

from __future__ import annotations

import re
from collections.abc import Callable

from .numbers import MAX, cardinal, decimal, digits, indian, ordinal, year

_MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]

# symbol → (major singular, major plural, minor singular, minor plural)
_CURRENCIES = {
    "$": ("dollar", "dollars", "cent", "cents"),
    "€": ("euro", "euros", "cent", "cents"),
    "£": ("pound", "pounds", "penny", "pence"),
    "₹": ("rupee", "rupees", "paisa", "paise"),
    "¥": ("yen", "yen", "", ""),
    "rs": ("rupee", "rupees", "paisa", "paise"),
    "inr": ("rupee", "rupees", "paisa", "paise"),
}
_SCALE_WORDS = {
    "k": "thousand",
    "thousand": "thousand",
    "m": "million",
    "mn": "million",
    "million": "million",
    "b": "billion",
    "bn": "billion",
    "billion": "billion",
    "lakh": "lakh",
    "lakhs": "lakh",
    "crore": "crore",
    "crores": "crore",
}
# unit → (singular, plural)
_UNITS = {
    "km": ("kilometer", "kilometers"),
    "m": ("meter", "meters"),
    "cm": ("centimeter", "centimeters"),
    "mm": ("millimeter", "millimeters"),
    "kg": ("kilogram", "kilograms"),
    "g": ("gram", "grams"),
    "mg": ("milligram", "milligrams"),
    "ml": ("milliliter", "milliliters"),
    "mL": ("milliliter", "milliliters"),
    "km/h": ("kilometer per hour", "kilometers per hour"),
    "kmph": ("kilometer per hour", "kilometers per hour"),
    "mph": ("mile per hour", "miles per hour"),
    "ft": ("foot", "feet"),
    "lb": ("pound", "pounds"),
    "lbs": ("pound", "pounds"),
    "KB": ("kilobyte", "kilobytes"),
    "kB": ("kilobyte", "kilobytes"),
    "MB": ("megabyte", "megabytes"),
    "GB": ("gigabyte", "gigabytes"),
    "TB": ("terabyte", "terabytes"),
    "Hz": ("hertz", "hertz"),
    "kHz": ("kilohertz", "kilohertz"),
    "MHz": ("megahertz", "megahertz"),
    "GHz": ("gigahertz", "gigahertz"),
    "ms": ("millisecond", "milliseconds"),
}
_ABBREVIATIONS = {
    "Dr.": "Doctor",
    "Mr.": "Mister",
    "Mrs.": "Missus",
    "Ms.": "Miz",
    "Prof.": "Professor",
    "vs.": "versus",
    "e.g.": "for example",
    "i.e.": "that is",
    "etc.": "et cetera",
}
_FRACTIONS = {2: ("half", "halves"), 4: ("quarter", "quarters")}

_NUM = r"\d[\d,]*(?:\.\d+)?"
_INDIAN_GROUPING = re.compile(r"\d{1,2}(?:,\d{2})+,\d{3}")


def _number(raw: str, *, indian_style: bool = False) -> str:
    """Words for a written number such as "1,234.5" or "1,50,000"."""
    plain = raw.replace(",", "")
    whole, _, frac = plain.partition(".")
    value = int(whole or "0")
    if value > MAX:
        return digits(plain)
    words = indian(value) if indian_style or _INDIAN_GROUPING.fullmatch(raw.split(".")[0]) else ""
    words = words or cardinal(value)
    return f"{words} point {digits(frac)}" if frac else words


def _plural(raw: str) -> bool:
    return raw.replace(",", "") not in ("1", "1.0", "-1")


def _currency(m: re.Match[str]) -> str:
    symbol = (m.group("sym") or m.group("code") or "").lower().rstrip(".")
    major, majors, minor, minors = _CURRENCIES[symbol]
    amount = m.group("amount")
    scale = _SCALE_WORDS.get((m.group("scale") or "").lower())
    indian_style = symbol in ("₹", "rs", "inr")
    if scale:
        return f"{_number(amount)} {scale} {majors}"
    whole, _, frac = amount.replace(",", "").partition(".")
    words = f"{_number(amount.split('.')[0], indian_style=indian_style)} "
    words += major if int(whole or "0") == 1 else majors
    if frac and minor and len(frac) == 2 and int(frac):
        cents = int(frac)
        words += f" and {cardinal(cents)} {minor if cents == 1 else minors}"
    elif frac:
        words = f"{_number(amount)} {majors}"
    return words


def _time(m: re.Match[str]) -> str:
    hour, minute = int(m.group("h")), int(m.group("m"))
    suffix = m.group("ampm")
    if hour > 23 or minute > 59 or (suffix and not 1 <= hour <= 12):
        return m.group(0)
    if minute == 0 and suffix:
        words = cardinal(hour)
    elif minute == 0:
        words = f"{cardinal(hour)} {'hundred' if hour > 12 or hour == 0 else "o'clock"}"
    elif minute < 10:
        words = f"{cardinal(hour)} oh {cardinal(minute)}"
    else:
        words = f"{cardinal(hour)} {cardinal(minute)}"
    if suffix:
        words += " AM" if suffix[0].lower() == "a" else " PM"
    return words


def _iso_date(m: re.Match[str]) -> str:
    y, mo, d = (int(m.group(i)) for i in (1, 2, 3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return m.group(0)
    return f"{_MONTHS[mo - 1]} {ordinal(d)}, {year(y)}"


def _unit(m: re.Match[str]) -> str:
    singular, plural = _UNITS[m.group("unit")]
    amount = m.group("amount")
    return f"{_number(amount)} {plural if _plural(amount) else singular}"


def _temperature(m: re.Match[str]) -> str:
    amount = m.group("amount")
    scale = {"c": " Celsius", "f": " Fahrenheit", "k": " Kelvin"}.get(
        (m.group("s") or "").lower(), ""
    )
    sign = "minus " if amount.startswith(("-", "−")) else ""
    value = amount.lstrip("-−")
    return f"{sign}{_number(value)} {'degree' if value == '1' else 'degrees'}{scale}"


def _fraction(m: re.Match[str]) -> str:
    num, den = int(m.group(1)), int(m.group(2))
    if den in _FRACTIONS:
        one, many = _FRACTIONS[den]
    else:
        one = ordinal(den)
        many = one + "s"
    return f"{cardinal(num)} {one if num == 1 else many}"


def _phone(m: re.Match[str]) -> str:
    return ", ".join(digits(group) for group in re.split(r"[-. ]", m.group(0)))


_RULES: list[tuple[re.Pattern[str], str | Callable[[re.Match[str]], str]]] = [
    (re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b"), _iso_date),
    (
        re.compile(
            r"(?<![\d:])(?P<h>\d{1,2}):(?P<m>\d{2})(?!:?\d)"
            r"(?:\s*(?P<ampm>[ap]\.?\s?m\b\.?))?",
            re.IGNORECASE,
        ),
        _time,
    ),
    (re.compile(r"(?<![\w-])(?:\(?\d{3}\)?[-. ])?\d{3}-\d{4}\b"), _phone),
    (
        re.compile(
            rf"(?:(?P<sym>[$€£₹¥])|\b(?P<code>Rs\.?|INR)\s?)\s?(?P<amount>{_NUM})"
            r"(?:\s?(?P<scale>k|mn?|bn?|thousand|million|billion|lakhs?|crores?)\b)?",
            re.IGNORECASE,
        ),
        _currency,
    ),
    (
        re.compile(rf"(?P<amount>[-−]?{_NUM})\s?°\s?(?P<s>[CFK](?![a-z]))?"),
        _temperature,
    ),
    (re.compile(rf"({_NUM})\s?%"), lambda m: f"{_number(m.group(1))} percent"),
    (
        re.compile(
            rf"(?P<amount>{_NUM})\s?(?P<unit>"
            + "|".join(sorted((re.escape(u) for u in _UNITS), key=len, reverse=True))
            + r")(?![\w/])",
        ),
        _unit,
    ),
    (
        re.compile(r"\b(\d+)(st|nd|rd|th)\b", re.IGNORECASE),
        lambda m: ordinal(int(m.group(1))) if int(m.group(1)) <= MAX else m.group(0),
    ),
    (re.compile(r"(?<![\d/])\b([1-9]\d?)/([2-9]|1[0-2])\b(?!/\d)"), _fraction),
    (
        re.compile(r"(?<![\w.-])(\d{1,4})\s?[-–]\s?(\d{1,4})(?![\w.-])"),
        lambda m: f"{m.group(1)} to {m.group(2)}",
    ),
    (
        re.compile(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,2}(?:,\d{2})+,\d{3}"),
        lambda m: _number(m.group(0)),
    ),
    (re.compile(r"(?<![\w.])\d+\.\d+(?![\w.]*\d)"), lambda m: decimal(m.group(0))),
    (re.compile(r"\s&\s"), " and "),
]
_ABBREVIATION = re.compile(
    r"(?<![\w.])(" + "|".join(re.escape(a) for a in _ABBREVIATIONS) + r")(?=\s|$)"
)


def normalize_english(text: str) -> str:
    """Spells out written forms; idempotent on already-normalized text."""
    text = _ABBREVIATION.sub(lambda m: _ABBREVIATIONS[m.group(1)], text)
    for pattern, repl in _RULES:
        text = pattern.sub(repl, text)
    return text


_DEVANAGARI = re.compile(r"[ऀ-ॿ]")
_LATIN = re.compile(r"[A-Za-z]")


def is_english(text: str, language: str | None) -> bool:
    """Whether English rules apply: the language says so, or (unset) the script is Latin."""
    if language:
        return language.lower().startswith("en")
    return len(_DEVANAGARI.findall(text)) <= len(_LATIN.findall(text))
