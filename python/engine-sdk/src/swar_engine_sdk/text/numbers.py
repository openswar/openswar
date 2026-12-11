# SPDX-License-Identifier: Apache-2.0
"""English number words: cardinals, ordinals, years, decimals and Indian (lakh/crore) grouping."""

from __future__ import annotations

_ONES = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
]
_TENS = ["_", "_", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_SCALES = ((10**12, "trillion"), (10**9, "billion"), (10**6, "million"), (1000, "thousand"))
_IRREGULAR_ORDINALS = {
    "one": "first",
    "two": "second",
    "three": "third",
    "five": "fifth",
    "eight": "eighth",
    "nine": "ninth",
    "twelve": "twelfth",
}

MAX = 10**15 - 1


def _below_100(n: int) -> str:
    if n < 20:
        return _ONES[n]
    tens, ones = divmod(n, 10)
    return _TENS[tens] + (f"-{_ONES[ones]}" if ones else "")


def _below_1000(n: int) -> str:
    hundreds, rest = divmod(n, 100)
    parts = [f"{_ONES[hundreds]} hundred"] if hundreds else []
    if rest:
        parts.append(_below_100(rest))
    return " ".join(parts)


def cardinal(n: int) -> str:
    """``1234`` → "one thousand two hundred thirty-four" (|n| ≤ 10^15 - 1)."""
    if n < 0:
        return f"minus {cardinal(-n)}"
    if n > MAX:
        raise ValueError("number too large")
    if n < 1000:
        return _below_1000(n) if n else "zero"
    parts = []
    for size, name in _SCALES:
        count, n = divmod(n, size)
        if count:
            parts.append(f"{_below_1000(count)} {name}")
    if n:
        parts.append(_below_1000(n))
    return " ".join(parts)


def indian(n: int) -> str:
    """``150000`` → "one lakh fifty thousand" (crore, lakh, thousand)."""
    if n < 0:
        return f"minus {indian(-n)}"
    if n < 1000:
        return cardinal(n)
    crores, n = divmod(n, 10**7)
    parts = [f"{indian(crores)} crore"] if crores else []
    lakhs, n = divmod(n, 10**5)
    if lakhs:
        parts.append(f"{_below_100(lakhs)} lakh")
    thousands, n = divmod(n, 1000)
    if thousands:
        parts.append(f"{_below_100(thousands)} thousand")
    if n:
        parts.append(_below_1000(n))
    return " ".join(parts)


def ordinal(n: int) -> str:
    """``21`` → "twenty-first"."""
    words = cardinal(n)
    head, sep, last = words.rpartition("-") if "-" in words.split()[-1] else words.rpartition(" ")
    if last in _IRREGULAR_ORDINALS:
        last = _IRREGULAR_ORDINALS[last]
    elif last.endswith("y"):
        last = last[:-1] + "ieth"
    else:
        last += "th"
    return f"{head}{sep}{last}"


def year(n: int) -> str:
    """``2026`` → "twenty twenty-six", ``1905`` → "nineteen oh five", ``2000`` → "two thousand"."""
    if not 1000 <= n <= 9999 or (n % 1000 < 10 and n // 1000 == 2) or n % 1000 == 0:
        return cardinal(n)
    high, low = divmod(n, 100)
    if low == 0:
        return f"{_below_100(high)} hundred"
    return f"{_below_100(high)} {'oh ' + _ONES[low] if low < 10 else _below_100(low)}"


def digits(s: str) -> str:
    """``"0134"`` → "zero one three four"."""
    return " ".join(_ONES[int(c)] for c in s if c.isdigit())


def decimal(s: str) -> str:
    """``"3.14"`` → "three point one four"; integers read as cardinals."""
    whole, _, frac = s.partition(".")
    words = cardinal(int(whole or "0"))
    return f"{words} point {digits(frac)}" if frac else words
