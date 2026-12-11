// SPDX-License-Identifier: Apache-2.0
//! Spoken punctuation and layout commands: "comma", "question mark", "new paragraph",
//! "open quote" … "close quote", "bullet point", and Hindi equivalents. "literal comma" keeps
//! the word. Punctuation the recognizer added around a command word is dropped.

use std::collections::HashMap;

use regex::{Captures, Regex};

use super::verbatim::Spans;

/// Quote marks are placeholders until spacing is tidied (a `"` alone cannot say which side
/// it attaches to).
pub const OPEN_QUOTE: char = '\u{E010}';
pub const CLOSE_QUOTE: char = '\u{E011}';

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Attach {
    /// Attaches to the previous word: "," "?" ")".
    Prev,
    /// Attaches to the next word: "(" and opening quotes.
    Next,
    /// Starts a new line; anything before is kept.
    Line,
    /// Stands alone with spaces on both sides: "—".
    Free,
    /// "period": also a noun, so only converted at a sentence boundary.
    Period,
}

struct Command {
    phrases: &'static [&'static str],
    mark: &'static str,
    attach: Attach,
}

const OQ: &str = "\u{E010}";
const CQ: &str = "\u{E011}";

const ENGLISH: &[Command] = &[
    Command {
        phrases: &["comma"],
        mark: ",",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["question mark"],
        mark: "?",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["exclamation mark", "exclamation point"],
        mark: "!",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["colon"],
        mark: ":",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["semicolon", "semi colon"],
        mark: ";",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["full stop"],
        mark: ".",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["period"],
        mark: ".",
        attach: Attach::Period,
    },
    Command {
        phrases: &["ellipsis", "dot dot dot"],
        mark: "…",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["close quote", "end quote", "unquote"],
        mark: CQ,
        attach: Attach::Prev,
    },
    Command {
        phrases: &[
            "close paren",
            "close parenthesis",
            "close bracket",
            "end paren",
        ],
        mark: ")",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["open quote", "begin quote"],
        mark: OQ,
        attach: Attach::Next,
    },
    Command {
        phrases: &["open paren", "open parenthesis", "open bracket"],
        mark: "(",
        attach: Attach::Next,
    },
    Command {
        phrases: &["new line", "newline", "next line"],
        mark: "\n",
        attach: Attach::Line,
    },
    Command {
        phrases: &["new paragraph", "next paragraph"],
        mark: "\n\n",
        attach: Attach::Line,
    },
    Command {
        phrases: &["bullet point", "new bullet"],
        mark: "\n- ",
        attach: Attach::Line,
    },
    Command {
        phrases: &["em dash"],
        mark: "—",
        attach: Attach::Free,
    },
];

const HINDI: &[Command] = &[
    Command {
        phrases: &["अल्पविराम"],
        mark: ",",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["पूर्ण विराम", "पूर्णविराम"],
        mark: "।",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["प्रश्नचिह्न", "प्रश्न चिह्न", "प्रश्नवाचक चिह्न"],
        mark: "?",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["विस्मयादिबोधक चिह्न"],
        mark: "!",
        attach: Attach::Prev,
    },
    Command {
        phrases: &["नई लाइन", "नई पंक्ति"],
        mark: "\n",
        attach: Attach::Line,
    },
    Command {
        phrases: &["नया पैराग्राफ", "नया अनुच्छेद"],
        mark: "\n\n",
        attach: Attach::Line,
    },
];

fn normalize(phrase: &str) -> String {
    phrase
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub struct SpokenPunctuation {
    regex: Regex,
    commands: HashMap<String, (&'static str, Attach)>,
}

impl SpokenPunctuation {
    pub fn new(english: bool, hindi: bool) -> Option<Self> {
        let tables = [(english, ENGLISH), (hindi, HINDI)];
        let mut commands = HashMap::new();
        for (_, table) in tables.iter().filter(|(on, _)| *on) {
            for command in *table {
                for phrase in command.phrases {
                    commands.insert(normalize(phrase), (command.mark, command.attach));
                }
            }
        }
        if commands.is_empty() {
            return None;
        }
        let mut phrases: Vec<&String> = commands.keys().collect();
        phrases.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));
        let alternatives: Vec<String> = phrases
            .iter()
            .map(|p| {
                format!(
                    r"\b{}\b",
                    p.split(' ')
                        .map(regex::escape)
                        .collect::<Vec<_>>()
                        .join(r"\s+")
                )
            })
            .collect();
        let pattern = format!(
            r"(?P<pre>[,.;:!?।]?)(?P<sp>\s*)(?P<lit>(?i:\bliteral)\s+)?(?P<cmd>(?i:{}))(?P<post>[,.;:!?।]?)",
            alternatives.join("|")
        );
        let regex = Regex::new(&pattern).expect("punctuation regex");
        Some(Self { regex, commands })
    }

    pub fn apply(&self, text: &str, spans: &mut Spans) -> String {
        self.regex
            .replace_all(text, |c: &Captures| {
                let pre = c.name("pre").map_or("", |m| m.as_str());
                let sp = c.name("sp").map_or("", |m| m.as_str());
                let post = c.name("post").map_or("", |m| m.as_str());
                let cmd = &c["cmd"];
                if c.name("lit").is_some() {
                    return format!("{pre}{sp}{}{post}", spans.hold(cmd.to_string()));
                }
                let Some(&(mark, attach)) = self.commands.get(&normalize(cmd)) else {
                    return c[0].to_string();
                };
                match attach {
                    Attach::Prev => format!("{mark} "),
                    Attach::Next => format!("{pre} {mark}"),
                    Attach::Line => format!("{pre}{mark}"),
                    Attach::Free => format!("{pre} {mark} "),
                    Attach::Period => {
                        let end = c.get(0).map_or(text.len(), |m| m.end());
                        if !pre.is_empty() || at_sentence_boundary(&text[end..]) {
                            ". ".to_string()
                        } else {
                            c[0].to_string()
                        }
                    }
                }
            })
            .into_owned()
    }
}

/// True when what follows a spoken "period" looks like the end of a sentence.
fn at_sentence_boundary(rest: &str) -> bool {
    if rest.starts_with('\n') {
        return true;
    }
    let rest = rest.trim_start();
    let lower = rest.to_lowercase();
    let Some(first) = rest.chars().next() else {
        return true;
    };
    if [
        "new line",
        "newline",
        "new paragraph",
        "next line",
        "next paragraph",
    ]
    .iter()
    .any(|p| lower.starts_with(p))
    {
        return true;
    }
    let first_word = rest.split_whitespace().next().unwrap_or("");
    first.is_uppercase() && first_word != "I" && !first_word.starts_with("I'")
}

#[cfg(test)]
mod tests {
    use super::super::spacing::tidy;
    use super::*;

    fn run(text: &str) -> String {
        let p = SpokenPunctuation::new(true, true).unwrap();
        let mut spans = Spans::default();
        let out = tidy(&p.apply(text, &mut spans));
        spans.restore(&out)
    }

    #[test]
    fn basic_marks() {
        assert_eq!(
            run("hello comma how are you question mark"),
            "hello, how are you?"
        );
        assert_eq!(run("wow exclamation point"), "wow!");
        assert_eq!(
            run("note colon buy milk semicolon eggs full stop"),
            "note: buy milk; eggs."
        );
        assert_eq!(run("wait dot dot dot"), "wait…");
    }

    #[test]
    fn drops_recognizer_punctuation_around_commands() {
        assert_eq!(
            run("Hello, comma, how are you? Question mark."),
            "Hello, how are you?"
        );
        assert_eq!(run("Thanks. Period."), "Thanks.");
    }

    #[test]
    fn period_is_ambiguous() {
        assert_eq!(
            run("the trial period was long"),
            "the trial period was long"
        );
        assert_eq!(run("I am done period"), "I am done.");
        assert_eq!(run("I am done period The end"), "I am done. The end");
        assert_eq!(run("over a period I think"), "over a period I think");
    }

    #[test]
    fn layout_quotes_and_parens() {
        assert_eq!(
            run("Dear Ada comma new paragraph thanks"),
            "Dear Ada,\n\nthanks"
        );
        assert_eq!(
            run("list colon bullet point milk bullet point eggs"),
            "list:\n- milk\n- eggs"
        );
        assert_eq!(run("he said open quote hi close quote"), "he said \"hi\"");
        assert_eq!(
            run("Swar open paren beta close paren rocks"),
            "Swar (beta) rocks"
        );
        assert_eq!(run("one em dash two"), "one — two");
        assert_eq!(run("Hello. New line. World"), "Hello.\nWorld");
    }

    #[test]
    fn literal_escape() {
        assert_eq!(
            run("type the word literal comma here"),
            "type the word comma here"
        );
    }

    #[test]
    fn hindi_commands() {
        assert_eq!(run("नमस्ते अल्पविराम आप कैसे हैं प्रश्नचिह्न"), "नमस्ते, आप कैसे हैं?");
        assert_eq!(run("धन्यवाद पूर्ण विराम नई लाइन अगला"), "धन्यवाद।\nअगला");
    }

    #[test]
    fn leaves_words_inside_other_words() {
        assert_eq!(run("a colonial commander"), "a colonial commander");
    }
}
