// SPDX-License-Identifier: Apache-2.0
//! Deterministic dictation formatting, shared by the desktop and mobile apps.
//!
//! Turns raw speech-to-text output into typed text without a language model: snippets,
//! personal dictionary replacements and vocabulary casing, spoken URLs and emails, spoken
//! punctuation and layout commands, number words, spacing and capitalization. URLs, emails,
//! paths and code identifiers pass through untouched.
//!
//! ```
//! use swar_dictation::{Config, Formatter};
//!
//! let formatter = Formatter::new(Config::default()).unwrap();
//! let text = formatter.format("send twenty five copies to ada at example dot com period");
//! assert_eq!(text, "Send 25 copies to ada@example.com.");
//! ```

mod format;

use format::dictionary::PhraseTable;
use format::punctuation::SpokenPunctuation;
use format::verbatim::Spans;
use format::{numbers, spacing, verbatim};
use serde::{Deserialize, Serialize};

/// Which command tables and number rules apply.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    /// English and Hindi commands (code-switched speech is common).
    #[default]
    Auto,
    English,
    Hindi,
}

/// Say `from`, get `to`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Replacement {
    pub from: String,
    pub to: String,
}

/// Say `trigger`, get `expansion` (which may span several lines).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snippet {
    pub trigger: String,
    pub expansion: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub language: Language,
    /// Spoken punctuation and layout commands ("comma", "new line").
    pub spoken_punctuation: bool,
    /// Number words to digits ("twenty five" → 25).
    pub numbers: bool,
    /// Capitalize the first word of the text, each sentence and each line.
    pub capitalize: bool,
    pub replacements: Vec<Replacement>,
    /// Vocabulary whose spelling and casing is enforced ("GitHub", "Kubernetes").
    pub terms: Vec<String>,
    pub snippets: Vec<Snippet>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            language: Language::Auto,
            spoken_punctuation: true,
            numbers: true,
            capitalize: true,
            replacements: Vec::new(),
            terms: Vec::new(),
            snippets: Vec::new(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid dictionary: {0}")]
    Dictionary(#[from] regex::Error),
}

/// A compiled [`Config`]. Build once, format many times.
pub struct Formatter {
    config: Config,
    snippets: PhraseTable,
    replacements: PhraseTable,
    terms: PhraseTable,
    punctuation: Option<SpokenPunctuation>,
}

impl Formatter {
    pub fn new(config: Config) -> Result<Self, Error> {
        let snippets = PhraseTable::new(
            config
                .snippets
                .iter()
                .map(|s| (s.trigger.as_str(), s.expansion.as_str())),
        )?;
        let replacements = PhraseTable::new(
            config
                .replacements
                .iter()
                .map(|r| (r.from.as_str(), r.to.as_str())),
        )?;
        let terms = PhraseTable::new(config.terms.iter().map(|t| (t.as_str(), t.as_str())))?;
        let english = config.language != Language::Hindi;
        let hindi = config.language != Language::English;
        let punctuation = config
            .spoken_punctuation
            .then(|| SpokenPunctuation::new(english, hindi))
            .flatten();
        Ok(Self {
            config,
            snippets,
            replacements,
            terms,
            punctuation,
        })
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    /// Formats one dictation.
    pub fn format(&self, raw: &str) -> String {
        let mut spans = Spans::default();
        let text = self.snippets.apply(raw, &mut spans);
        let text = self.replacements.apply(&text, &mut spans);
        let text = verbatim::protect(&text, &mut spans);
        let text = self.terms.apply(&text, &mut spans);
        let text = match &self.punctuation {
            Some(p) => p.apply(&text, &mut spans),
            None => text,
        };
        let text = if self.config.numbers && self.config.language != Language::Hindi {
            numbers::convert(&text)
        } else {
            text
        };
        let text = spacing::tidy(&text);
        let text = if self.config.capitalize {
            spacing::capitalize(&text)
        } else {
            text
        };
        spans.restore(&text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn formatter(config: Config) -> Formatter {
        Formatter::new(config).unwrap()
    }

    #[test]
    fn end_to_end_defaults() {
        let f = formatter(Config::default());
        assert_eq!(
            f.format("hi team comma the build is ninety nine percent done period new paragraph see https://swar.dev/status"),
            "Hi team, the build is 99% done.\n\nSee https://swar.dev/status"
        );
        assert_eq!(f.format("  "), "");
        assert_eq!(
            f.format("Already formatted, fine."),
            "Already formatted, fine."
        );
    }

    #[test]
    fn verbatim_spans_survive_every_pass() {
        let f = formatter(Config::default());
        assert_eq!(
            f.format("run parse_args in ~/code/swar/main.rs comma then open swar.dev"),
            "Run parse_args in ~/code/swar/main.rs, then open swar.dev"
        );
    }

    #[test]
    fn dictionary_terms_and_snippets() {
        let f = formatter(Config {
            replacements: vec![Replacement {
                from: "swar ai".into(),
                to: "Swar AI".into(),
            }],
            terms: vec!["GitHub".into(), "Kubernetes".into()],
            snippets: vec![Snippet {
                trigger: "my sign off".into(),
                expansion: "Best,\nAda Lovelace".into(),
            }],
            ..Config::default()
        });
        assert_eq!(
            f.format("push swar ai to github and kubernetes period new paragraph my sign off"),
            "Push Swar AI to GitHub and Kubernetes.\n\nBest,\nAda Lovelace"
        );
    }

    #[test]
    fn options_turn_passes_off() {
        let f = formatter(Config {
            spoken_punctuation: false,
            numbers: false,
            capitalize: false,
            ..Config::default()
        });
        assert_eq!(f.format("twenty five comma"), "twenty five comma");
    }

    #[test]
    fn hindi_only_skips_english_commands() {
        let f = formatter(Config {
            language: Language::Hindi,
            ..Config::default()
        });
        assert_eq!(f.format("नमस्ते अल्पविराम comma"), "नमस्ते, comma");
    }

    #[test]
    fn config_from_json() {
        let config: Config = serde_json::from_str(
            r#"{"language":"english","terms":["Swar"],"snippets":[{"trigger":"brb","expansion":"be right back"}]}"#,
        )
        .unwrap();
        assert!(config.spoken_punctuation);
        let f = formatter(config);
        assert_eq!(f.format("brb from swar"), "be right back from Swar");
    }
}
