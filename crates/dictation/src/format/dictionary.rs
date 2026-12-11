// SPDX-License-Identifier: Apache-2.0
//! Phrase tables matched case-insensitively on word boundaries: snippets, replacements and
//! vocabulary terms. Output is held verbatim so later passes do not alter it.

use std::collections::HashMap;

use regex::{Captures, Regex};

use super::verbatim::Spans;

fn normalize(phrase: &str) -> String {
    phrase
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// A compiled phrase → output table.
pub struct PhraseTable {
    regex: Option<Regex>,
    outputs: HashMap<String, String>,
}

impl PhraseTable {
    /// `entries` are (spoken phrase, output). Later duplicates win; empty phrases are skipped.
    pub fn new<'a>(
        entries: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Result<Self, regex::Error> {
        let mut outputs = HashMap::new();
        for (from, to) in entries {
            let key = normalize(from);
            if !key.is_empty() {
                outputs.insert(key, to.to_string());
            }
        }
        if outputs.is_empty() {
            return Ok(Self {
                regex: None,
                outputs,
            });
        }
        let mut keys: Vec<&String> = outputs.keys().collect();
        // Longest first so "new york city" wins over "new york".
        keys.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
        let alternatives: Vec<String> = keys
            .iter()
            .map(|key| {
                let body = key
                    .split(' ')
                    .map(regex::escape)
                    .collect::<Vec<_>>()
                    .join(r"\s+");
                let start = if key.starts_with(is_word) { r"\b" } else { "" };
                let end = if key.ends_with(is_word) { r"\b" } else { "" };
                format!("{start}{body}{end}")
            })
            .collect();
        let regex = Regex::new(&format!("(?i)(?:{})", alternatives.join("|")))?;
        Ok(Self {
            regex: Some(regex),
            outputs,
        })
    }

    /// Replaces every phrase with its held output.
    pub fn apply(&self, text: &str, spans: &mut Spans) -> String {
        let Some(regex) = &self.regex else {
            return text.to_string();
        };
        regex
            .replace_all(text, |c: &Captures| {
                match self.outputs.get(&normalize(&c[0])) {
                    Some(output) => spans.hold(output.clone()),
                    None => c[0].to_string(),
                }
            })
            .into_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(entries: &[(&str, &str)], text: &str) -> String {
        let table = PhraseTable::new(entries.iter().copied()).unwrap();
        let mut spans = Spans::default();
        let held = table.apply(text, &mut spans);
        spans.restore(&held)
    }

    #[test]
    fn replaces_whole_words_case_insensitively() {
        let entries = [
            ("swar", "Swar"),
            ("vumble studios", "Vumble Studios"),
            ("k8s", "Kubernetes"),
        ];
        assert_eq!(
            run(&entries, "swar by Vumble  Studios on k8s"),
            "Swar by Vumble Studios on Kubernetes"
        );
        assert_eq!(run(&entries, "swarm"), "swarm");
    }

    #[test]
    fn longest_phrase_wins_and_symbols_match() {
        let entries = [("new york", "NY"), ("new york city", "NYC"), ("c++", "C++")];
        assert_eq!(
            run(&entries, "new york city and new york in c++"),
            "NYC and NY in C++"
        );
    }

    #[test]
    fn empty_table_is_identity() {
        assert_eq!(run(&[], "hello"), "hello");
        assert_eq!(run(&[("  ", "x")], "hello"), "hello");
    }
}
