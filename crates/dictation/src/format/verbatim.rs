// SPDX-License-Identifier: Apache-2.0
//! Spans that later passes must not touch (URLs, emails, paths, code identifiers, snippet
//! expansions) are swapped for placeholders and restored at the end.

use std::sync::LazyLock;

use regex::{Captures, Regex};

const OPEN: char = '\u{E000}';
const CLOSE: char = '\u{E001}';

static TLD: &str = "com|org|net|io|ai|dev|in|co|app|edu|gov|me|info|xyz|uk|us";

/// Spoken TLDs: common English words ("in", "me", "us") only after "co dot".
static SPOKEN_TLD: &str = r"com|org|net|io|ai|dev|app|edu|gov|xyz|co\s+dot\s+(?:in|uk)";

/// Words that precede "at" in prose ("look at", "is at"), so are never an email's local part.
const NOT_LOCAL: &[&str] = &[
    "look",
    "looking",
    "looked",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "me",
    "us",
    "them",
    "him",
    "her",
    "it",
    "you",
    "stay",
    "staying",
    "arrive",
    "arrived",
    "available",
    "meet",
    "see",
    "find",
    "found",
    "go",
    "went",
    "work",
    "works",
    "working",
    "live",
    "lives",
    "here",
    "there",
    "visit",
    "check",
];

static VERBATIM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(?x)
        (?:https?://|www\.)[^\s<>"]*[^\s<>".,;:!?)\]'] # URL (trailing punctuation excluded)
      | [\w.+-]+@[\w-]+(?:\.[\w-]+)+                    # email
      | (?:~|\.{{1,2}})?/(?:[\w.-]+/)*[\w.-]*[\w-]      # unix path
      | [A-Za-z]:\\[^\s]*[^\s.,;:!?)]                   # windows path
      | \b[\w-]+(?:\.[\w-]+)*\.(?:{TLD})\b(?:/[^\s]*[^\s.,;:!?)])? # bare domain
      | \b[A-Za-z]+(?:_[A-Za-z0-9]+)+\b                 # snake_case
      | \b[a-z]+(?:[A-Z][a-z0-9]*)+\b                   # camelCase
    "#
    ))
    .expect("verbatim regex")
});

/// "john dot smith at example dot com" → "john.smith@example.com".
static SPOKEN_EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)\b([a-z0-9]+(?:\s+(?:dot|underscore)\s+[a-z0-9]+)*)\s+at\s+([a-z0-9-]+(?:\s+dot\s+[a-z0-9-]+)*)\s+dot\s+({SPOKEN_TLD})\b"
    ))
    .expect("email regex")
});

/// "example dot com" → "example.com".
static SPOKEN_DOMAIN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)\b([a-z0-9-]+(?:\s+dot\s+[a-z0-9-]+)*)\s+dot\s+({SPOKEN_TLD})\b"
    ))
    .expect("domain regex")
});

static SPOKEN_JOINERS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+(dot|underscore)\s+").expect("joiner regex"));

fn join_spoken(s: &str) -> String {
    SPOKEN_JOINERS
        .replace_all(s, |c: &Captures| {
            if c[1].eq_ignore_ascii_case("dot") {
                "."
            } else {
                "_"
            }
        })
        .to_lowercase()
}

#[derive(Default)]
pub struct Spans(Vec<String>);

impl Spans {
    /// Stores `span` and returns its placeholder.
    pub fn hold(&mut self, span: String) -> String {
        self.0.push(span);
        format!("{OPEN}{}{CLOSE}", self.0.len() - 1)
    }

    pub fn restore(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(start) = rest.find(OPEN) {
            out.push_str(&rest[..start]);
            let after = &rest[start + OPEN.len_utf8()..];
            match after.find(CLOSE) {
                Some(end) => {
                    let index: usize = after[..end].parse().unwrap_or(usize::MAX);
                    out.push_str(self.0.get(index).map_or("", String::as_str));
                    rest = &after[end + CLOSE.len_utf8()..];
                }
                None => {
                    rest = after;
                }
            }
        }
        out.push_str(rest);
        out
    }
}

/// Joins spoken emails/domains, then replaces every verbatim span with a placeholder.
pub fn protect(text: &str, spans: &mut Spans) -> String {
    let text = SPOKEN_EMAIL.replace_all(text, |c: &Captures| {
        let domain = format!("{}.{}", join_spoken(&c[2]), join_spoken(&c[3]));
        let local = &c[1];
        if NOT_LOCAL.iter().any(|w| local.eq_ignore_ascii_case(w)) {
            format!("{local} at {domain}")
        } else {
            format!("{}@{domain}", join_spoken(local))
        }
    });
    let text = SPOKEN_DOMAIN.replace_all(&text, |c: &Captures| {
        format!("{}.{}", join_spoken(&c[1]), join_spoken(&c[2]))
    });
    VERBATIM
        .replace_all(&text, |c: &Captures| spans.hold(c[0].to_string()))
        .into_owned()
}

/// True for the placeholder characters (so other passes can treat them as opaque words).
pub fn is_placeholder_char(c: char) -> bool {
    c == OPEN || c == CLOSE
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(text: &str) -> (String, String) {
        let mut spans = Spans::default();
        let held = protect(text, &mut spans);
        let restored = spans.restore(&held);
        (held, restored)
    }

    #[test]
    fn protects_urls_emails_paths_and_identifiers() {
        for (input, kept) in [
            (
                "see https://swar.dev/docs?a=1.",
                "https://swar.dev/docs?a=1",
            ),
            ("mail ada@example.co.uk now", "ada@example.co.uk"),
            ("open ~/code/swar/main.rs please", "~/code/swar/main.rs"),
            ("in C:\\Users\\ada\\notes.txt.", "C:\\Users\\ada\\notes.txt"),
            ("go to swar.dev, then", "swar.dev"),
            ("call parse_args first", "parse_args"),
            ("the useState hook", "useState"),
        ] {
            let (held, restored) = roundtrip(input);
            assert!(!held.contains(kept), "{input}: {held}");
            assert!(restored.contains(kept), "{input}: {restored}");
        }
    }

    #[test]
    fn joins_spoken_addresses() {
        assert_eq!(
            roundtrip("write to john dot smith at gmail dot com today").1,
            "write to john.smith@gmail.com today"
        );
        assert_eq!(
            roundtrip("visit vumble studios dot com").1,
            "visit vumble studios.com"
        );
        assert_eq!(
            roundtrip("It is at Example dot COM").1,
            "It is at example.com"
        );
        assert_eq!(
            roundtrip("mail ravi at example dot co dot in").1,
            "mail ravi@example.co.in"
        );
        assert_eq!(
            roundtrip("put a dot in the middle").1,
            "put a dot in the middle"
        );
    }

    #[test]
    fn leaves_plain_prose_alone() {
        let text = "Meet me at noon. The end.";
        assert_eq!(roundtrip(text), (text.to_string(), text.to_string()));
    }
}
