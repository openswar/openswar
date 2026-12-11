// SPDX-License-Identifier: Apache-2.0
//! Whitespace cleanup around punctuation and sentence capitalization.

use std::sync::LazyLock;

use regex::Regex;

use super::punctuation::{CLOSE_QUOTE, OPEN_QUOTE};
use super::verbatim::is_placeholder_char;

static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t]+").expect("spaces"));
static AROUND_NEWLINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r" ?\n ?").expect("newline"));
static BEFORE_CLOSER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("( )([,.;:!?।…)%\u{E011}])").expect("before closer"));
static AFTER_OPENER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("([(\u{E010}]) ").expect("after opener"));

/// Collapses runs of spaces, removes spaces before closing punctuation and after opening
/// punctuation, trims lines, and renders quote marks.
pub fn tidy(text: &str) -> String {
    let text = SPACES.replace_all(text, " ");
    let text = AROUND_NEWLINE.replace_all(&text, "\n");
    let text = BEFORE_CLOSER.replace_all(&text, "$2");
    let text = AFTER_OPENER.replace_all(&text, "$1");
    text.trim_matches(|c: char| c == ' ' || c == '\t')
        .replace([OPEN_QUOTE, CLOSE_QUOTE], "\"")
}

const ABBREVIATIONS: &[&str] = &[
    "e.g", "i.e", "vs", "mr", "mrs", "ms", "dr", "st", "prof", "approx", "cf",
];

fn ends_abbreviation(before: &str) -> bool {
    let word: String = before
        .chars()
        .rev()
        .take_while(|c| c.is_alphabetic() || *c == '.')
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let word = word.to_lowercase();
    ABBREVIATIONS.contains(&word.as_str()) || (word.chars().count() == 1 && word != "i")
}

/// Upper-cases the first letter of the text and of each sentence and line.
pub fn capitalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending = true;
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        if pending {
            if c.is_alphabetic() {
                out.extend(c.to_uppercase());
                pending = false;
                continue;
            }
            let skippable =
                c.is_whitespace() || matches!(c, '"' | '\'' | '(' | '-' | '*') || c == OPEN_QUOTE;
            if !skippable || is_placeholder_char(c) {
                pending = false;
            }
        }
        out.push(c);
        let next_is_space = chars.peek().is_some_and(|(_, n)| n.is_whitespace());
        match c {
            '\n' => pending = true,
            '!' | '?' | '…' | '।' if next_is_space => pending = true,
            '.' if next_is_space && !ends_abbreviation(&text[..i]) => pending = true,
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tidies_spacing() {
        assert_eq!(tidy("  hello ,  world ! "), "hello, world!");
        assert_eq!(tidy("one \n two"), "one\ntwo");
        assert_eq!(tidy("say \u{E010} hi \u{E011} ( now )"), "say \"hi\" (now)");
    }

    #[test]
    fn capitalizes_sentences_and_lines() {
        assert_eq!(
            capitalize("hello. how are you? fine"),
            "Hello. How are you? Fine"
        );
        assert_eq!(capitalize("list:\n- milk\n- eggs"), "List:\n- Milk\n- Eggs");
        assert_eq!(capitalize("pi is 3.14 ok"), "Pi is 3.14 ok");
        assert_eq!(
            capitalize("see e.g. this and Dr. who"),
            "See e.g. this and Dr. who"
        );
        assert_eq!(capitalize("he said \"hi. there\""), "He said \"hi. There\"");
    }
}
