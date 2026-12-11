// SPDX-License-Identifier: Apache-2.0
//! English number words → digits: "twenty five" → 25, "nineteen eighty four" → 1984,
//! "three point five" → 3.5, "fifty percent" → 50%, "twenty first" → 21st,
//! "five five five one two one two" → 5551212. Small standalone numbers ("two apples")
//! stay as words, following common style guides.

use std::sync::LazyLock;

use regex::Regex;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Unit,
    Teen,
    Tens,
    Hundred,
    Scale,
}

fn word_value(w: &str) -> Option<(Kind, u64)> {
    let v = match w {
        "zero" | "oh" => (Kind::Unit, 0),
        "one" => (Kind::Unit, 1),
        "two" => (Kind::Unit, 2),
        "three" => (Kind::Unit, 3),
        "four" => (Kind::Unit, 4),
        "five" => (Kind::Unit, 5),
        "six" => (Kind::Unit, 6),
        "seven" => (Kind::Unit, 7),
        "eight" => (Kind::Unit, 8),
        "nine" => (Kind::Unit, 9),
        "ten" => (Kind::Teen, 10),
        "eleven" => (Kind::Teen, 11),
        "twelve" => (Kind::Teen, 12),
        "thirteen" => (Kind::Teen, 13),
        "fourteen" => (Kind::Teen, 14),
        "fifteen" => (Kind::Teen, 15),
        "sixteen" => (Kind::Teen, 16),
        "seventeen" => (Kind::Teen, 17),
        "eighteen" => (Kind::Teen, 18),
        "nineteen" => (Kind::Teen, 19),
        "twenty" => (Kind::Tens, 20),
        "thirty" => (Kind::Tens, 30),
        "forty" => (Kind::Tens, 40),
        "fifty" => (Kind::Tens, 50),
        "sixty" => (Kind::Tens, 60),
        "seventy" => (Kind::Tens, 70),
        "eighty" => (Kind::Tens, 80),
        "ninety" => (Kind::Tens, 90),
        "hundred" => (Kind::Hundred, 100),
        "thousand" => (Kind::Scale, 1_000),
        "million" => (Kind::Scale, 1_000_000),
        "billion" => (Kind::Scale, 1_000_000_000),
        _ => return None,
    };
    Some(v)
}

/// Ordinal words and the cardinal word they stand for.
fn ordinal_base(w: &str) -> Option<&'static str> {
    Some(match w {
        "first" => "one",
        "second" => "two",
        "third" => "three",
        "fourth" => "four",
        "fifth" => "five",
        "sixth" => "six",
        "seventh" => "seven",
        "eighth" => "eight",
        "ninth" => "nine",
        "tenth" => "ten",
        "eleventh" => "eleven",
        "twelfth" => "twelve",
        "thirteenth" => "thirteen",
        "fourteenth" => "fourteen",
        "fifteenth" => "fifteen",
        "sixteenth" => "sixteen",
        "seventeenth" => "seventeen",
        "eighteenth" => "eighteen",
        "nineteenth" => "nineteen",
        "twentieth" => "twenty",
        "thirtieth" => "thirty",
        "fortieth" => "forty",
        "fiftieth" => "fifty",
        "sixtieth" => "sixty",
        "seventieth" => "seventy",
        "eightieth" => "eighty",
        "ninetieth" => "ninety",
        "hundredth" => "hundred",
        "thousandth" => "thousand",
        "millionth" => "million",
        _ => return None,
    })
}

fn ordinal_suffix(n: u64) -> &'static str {
    match (n % 10, n % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    }
}

fn group_thousands(n: u64) -> String {
    let digits = n.to_string();
    if n < 10_000 {
        return digits;
    }
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// Parsed run of number words.
#[derive(Debug, Default)]
struct Run {
    /// Index (in `words`) one past the last consumed word.
    end: usize,
    rendered: String,
    convert: bool,
}

/// Parses number words starting at `words[start]` (lowercase, no punctuation).
fn parse(words: &[&str], start: usize) -> Option<Run> {
    // Digit strings: three or more single digits ("five five five one two") → "55512".
    if words[start] == "oh" {
        return None;
    }
    let digits: Vec<u64> = words[start..]
        .iter()
        .map_while(|w| match word_value(w) {
            Some((Kind::Unit, v)) => Some(v),
            _ => None,
        })
        .collect();
    if digits.len() >= 3 {
        let rendered = digits.iter().map(u64::to_string).collect();
        return Some(Run {
            end: start + digits.len(),
            rendered,
            convert: true,
        });
    }

    let mut total = 0u64;
    let mut current = 0u64;
    let mut last: Option<Kind> = None;
    let mut last_scale = u64::MAX;
    let mut year_high: Option<u64> = None;
    let mut i = start;
    let mut ordinal = false;
    let mut words_used = 0;
    let mut after_oh = false;

    while i < words.len() {
        let raw = words[i];
        let (word, is_ordinal) = match ordinal_base(raw) {
            Some(base) => (base, true),
            None => (raw, false),
        };
        if word == "and" {
            // "one hundred and five": only between a hundred/scale and what follows.
            if matches!(last, Some(Kind::Hundred | Kind::Scale))
                && words.get(i + 1).and_then(|w| word_value(w)).is_some()
            {
                i += 1;
                continue;
            }
            break;
        }
        let Some((kind, value)) = word_value(word) else {
            break;
        };
        let small = current % 100;
        let allowed = match (kind, last) {
            (_, None) => !matches!(kind, Kind::Hundred | Kind::Scale),
            // "twenty oh five"
            (Kind::Unit, Some(Kind::Teen | Kind::Tens))
                if raw == "oh"
                    && year_high.is_none()
                    && total == 0
                    && (10..100).contains(&current) =>
            {
                year_high = Some(current);
                current = 0;
                after_oh = true;
                true
            }
            (Kind::Unit, Some(Kind::Unit)) if after_oh => {
                after_oh = false;
                true
            }
            (Kind::Unit, Some(Kind::Tens)) => small.is_multiple_of(10),
            (Kind::Unit | Kind::Teen | Kind::Tens, Some(Kind::Hundred | Kind::Scale)) => true,
            (Kind::Hundred, Some(Kind::Unit | Kind::Teen)) => current < 100,
            (Kind::Scale, Some(_)) => current > 0 && value < last_scale,
            // Year style: "nineteen eighty four", "twenty twenty six", "twenty oh five".
            (Kind::Teen | Kind::Tens, Some(Kind::Teen | Kind::Tens | Kind::Unit))
                if year_high.is_none()
                    && total == 0
                    && (10..100).contains(&current)
                    && !is_ordinal =>
            {
                year_high = Some(current);
                current = 0;
                true
            }
            _ => false,
        };
        if !allowed {
            break;
        }
        match kind {
            Kind::Unit | Kind::Teen | Kind::Tens => current += value,
            Kind::Hundred => current = current.max(1) * 100,
            Kind::Scale => {
                total += current.max(1) * value;
                current = 0;
                last_scale = value;
            }
        }
        last = Some(kind);
        i += 1;
        words_used += 1;
        if is_ordinal {
            ordinal = true;
            break;
        }
    }
    if words_used == 0 {
        return None;
    }
    let mut value = total + current;
    if let Some(high) = year_high {
        value = high * 100 + current;
    }

    // Decimal part: "point five", "point two five".
    let mut fraction = String::new();
    if !ordinal && words.get(i) == Some(&"point") {
        let mut j = i + 1;
        while let Some((Kind::Unit, d)) = words.get(j).and_then(|w| word_value(w)) {
            fraction.push_str(&d.to_string());
            j += 1;
        }
        if !fraction.is_empty() {
            i = j;
        }
    }
    let percent = !ordinal && words.get(i) == Some(&"percent");
    if percent {
        i += 1;
    }

    let mut rendered = if year_high.is_some() {
        value.to_string()
    } else {
        group_thousands(value)
    };
    if !fraction.is_empty() {
        rendered = format!("{rendered}.{fraction}");
    }
    if ordinal {
        rendered.push_str(ordinal_suffix(value));
    }
    if percent {
        rendered.push('%');
    }
    let convert = value >= 10
        || !fraction.is_empty()
        || percent
        || year_high.is_some()
        || (ordinal && words_used >= 2);
    Some(Run {
        end: i,
        rendered,
        convert,
    })
}

static PERCENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(\d) percent\b").expect("percent regex"));

static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z]+").expect("token regex"));

/// Rewrites number-word runs in `text`. Words may be separated by spaces or hyphens.
pub fn convert(text: &str) -> String {
    let tokens: Vec<_> = TOKEN.find_iter(text).collect();
    let lower: Vec<String> = tokens.iter().map(|m| m.as_str().to_lowercase()).collect();
    let mut out = String::with_capacity(text.len());
    let mut copied = 0; // byte offset in `text` already copied
    let mut i = 0;
    while i < tokens.len() {
        // A run continues only across single spaces or hyphens.
        let mut end = i + 1;
        while end < tokens.len() {
            let gap = &text[tokens[end - 1].end()..tokens[end].start()];
            if gap == " " || gap == "-" {
                end += 1;
            } else {
                break;
            }
        }
        let words: Vec<&str> = lower[i..end].iter().map(String::as_str).collect();
        match parse(&words, 0) {
            Some(run) if run.convert => {
                let first = tokens[i];
                let last = tokens[i + run.end - 1];
                out.push_str(&text[copied..first.start()]);
                out.push_str(&run.rendered);
                copied = last.end();
                i += run.end;
            }
            Some(run) => i += run.end.max(1),
            None => i += 1,
        }
    }
    out.push_str(&text[copied..]);
    PERCENT.replace_all(&out, "$1%").into_owned()
}

#[cfg(test)]
mod tests {
    use super::convert;

    #[test]
    fn cardinals() {
        assert_eq!(convert("I have twenty five apples"), "I have 25 apples");
        assert_eq!(convert("twenty-five"), "25");
        assert_eq!(convert("one hundred and five people"), "105 people");
        assert_eq!(convert("two thousand three hundred"), "2300");
        assert_eq!(convert("three million two hundred thousand"), "3,200,000");
        assert_eq!(convert("fifteen hundred"), "1500");
    }

    #[test]
    fn small_numbers_stay_words() {
        assert_eq!(
            convert("I want two apples and one pear"),
            "I want two apples and one pear"
        );
        assert_eq!(convert("one of them"), "one of them");
        assert_eq!(convert("a second chance"), "a second chance");
        assert_eq!(convert("first come"), "first come");
        assert_eq!(convert("oh oh oh"), "oh oh oh");
        assert_eq!(convert("a hundred times"), "a hundred times");
        assert_eq!(convert("about 50 percent"), "about 50%");
    }

    #[test]
    fn years_decimals_percent_ordinals_digits() {
        assert_eq!(convert("born in nineteen eighty four"), "born in 1984");
        assert_eq!(convert("since twenty twenty six"), "since 2026");
        assert_eq!(convert("in twenty oh five"), "in 2005");
        assert_eq!(convert("about three point five times"), "about 3.5 times");
        assert_eq!(convert("nine percent"), "9%");
        assert_eq!(convert("the twenty first of May"), "the 21st of May");
        assert_eq!(convert("the thirty second floor"), "the 32nd floor");
        assert_eq!(
            convert("call five five five one two one two"),
            "call 5551212"
        );
    }

    #[test]
    fn respects_punctuation_between_numbers() {
        assert_eq!(convert("twenty, thirty"), "20, 30");
        assert_eq!(convert("Twenty five."), "25.");
    }
}
