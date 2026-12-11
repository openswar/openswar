---

title: Pronunciation dictionaries
description: Control how names, acronyms and terms are spoken, with alias and IPA rules and PLS import/export.
sidebar: { order: 4 }
---

A pronunciation dictionary is a list of rules owned by a workspace. Each rule matches a **grapheme** (the written form) and says how to speak it:

- `alias`: say this text instead (`"SQL"` → `"sequel"`). Works with every engine.
- `phoneme`: an IPA pronunciation (`"tomato"` → `"təmˈɑːtoʊ"`). Used by engines that accept phonemes (Kokoro today); other engines speak the alias if the rule has one, otherwise the original text.

Matching is case-insensitive unless `case_sensitive` is true. Graphemes that start or end with a letter or digit only match whole words, so `SQL` does not match inside `SQLite`. Rules apply in order, and the first rule that matches at a position wins.

Managing dictionaries needs the `pronunciation` scope. Using them in speech requests only needs `audio`.

## Endpoints

| Method   | Path                                      | Purpose                                                         |
| -------- | ----------------------------------------- | --------------------------------------------------------------- |
| `GET`    | `/v1/pronunciation-dictionaries`          | List dictionaries (without rules)                               |
| `POST`   | `/v1/pronunciation-dictionaries`          | Create from `name`, optional `description`, `language`, `rules` |
| `POST`   | `/v1/pronunciation-dictionaries/import`   | Create from a PLS lexicon (`name`, `pls`)                       |
| `POST`   | `/v1/pronunciation-dictionaries/preview`  | Show how dictionaries rewrite a text                            |
| `GET`    | `/v1/pronunciation-dictionaries/{id}`     | Get one with its rules                                          |
| `GET`    | `/v1/pronunciation-dictionaries/{id}/pls` | Download as PLS                                                 |
| `PATCH`  | `/v1/pronunciation-dictionaries/{id}`     | Rename, or replace the rules (bumps `version`)                  |
| `DELETE` | `/v1/pronunciation-dictionaries/{id}`     | Delete                                                          |

A dictionary holds up to 5,000 rules.

```bash
curl -s http://localhost:8080/v1/pronunciation-dictionaries \
  -H "Authorization: Bearer $SWAR_API_KEY" -H 'content-type: application/json' \
  -d '{"name":"Brand","rules":[{"grapheme":"OpenSwar","phoneme":"sʋər"},{"grapheme":"SQL","alias":"sequel"}]}'
```

## Using dictionaries

Pass up to three ids, in priority order, as `pronunciation_dictionaries`:

- `POST /v1/audio/speech`: in the JSON body. The response header `x-swar-pronunciation-matches` gives the number of replacements.
- `/v1/audio/speech/stream`: in `session.update`. Rules apply to text appended afterwards. An unknown id sends a non-fatal `unknown_dictionary` error, and the session continues without dictionaries.

```python
from swar import OpenSwar

swar = OpenSwar()
audio = swar.speech.create(input="OpenSwar speaks SQL.", pronunciation_dictionaries=["<id>"])
```

## PLS

Import accepts [W3C PLS 1.0](https://www.w3.org/TR/pronunciation-lexicon/). Every `<grapheme>` of a `<lexeme>` becomes a rule with the lexeme's first `<phoneme>` and `<alias>`. Phonemes must be IPA. Lexemes whose phonemes use another alphabet (such as X-SAMPA) keep only their alias, and are skipped if they have none; the response reports the count as `skipped`. Export always writes IPA. `case_sensitive` has no PLS equivalent and is not exported.
