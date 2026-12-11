---

title: Text normalization and audio tags
description: How OpenSwar prepares text before an engine speaks it.
sidebar: { order: 5 }
---

Before synthesis, every request goes through the same preparation in the worker (`swar_engine_sdk.text`), whichever engine speaks it.

## Audio tags

Bracketed directions such as `[whispers]`, `[laughs]`, `[sighs]` or `[long pause]` are recognized, including common spellings (`[whispering]`, `[laughing]`). Engines with the `audio_tags` feature receive the canonical tag and render it. For engines without it (Kokoro today), tags are removed so they are never read aloud. Pause tags become punctuation, and other short bracketed directions such as `[softly]` are dropped. Brackets that do not look like a direction, such as `[1]`, are left alone. A request containing only tags fails with 400.

Canonical tags: whispers, laughs, chuckles, sighs, gasps, coughs, clears throat, crying, shouting, excited, sad, angry, happy, calm, nervous, curious, sarcastic, pause, short pause, long pause.

## Normalization

`apply_text_normalization` on `POST /v1/audio/speech` and in the speech stream's `session.update` controls whether written forms are spelled out:

- `auto` (default): on, unless the engine declares the `text_normalization` feature (it reads these forms itself).
- `on`: always.
- `off`: never; the engine gets the text as written, minus audio tags.

Rules are chosen by `language`, or by script when no language is given: English for mostly Latin text, Hindi for mostly Devanagari. Other languages are not normalized yet.

### English

| Written                 | Spoken                                                     |
| ----------------------- | ---------------------------------------------------------- |
| `$5.50`, `€12`          | five dollars and fifty cents, twelve euros                 |
| `₹1,50,000`, `Rs. 500`  | one lakh fifty thousand rupees, five hundred rupees        |
| `$5M`                   | five million dollars                                       |
| `50%`                   | fifty percent                                              |
| `3:30 pm`, `14:00`      | three thirty PM, fourteen hundred                          |
| `2026-12-04`            | December fourth, twenty twenty-six                         |
| `1st`, `21st`           | first, twenty-first                                        |
| `25°C`, `-5°F`          | twenty-five degrees Celsius, minus five degrees Fahrenheit |
| `10 km`, `5 GB`, `1 kg` | ten kilometers, five gigabytes, one kilogram               |
| `1/2`, `3/4`            | one half, three quarters                                   |
| `555-0134`              | five five five, zero one three four                        |
| `10-20`                 | 10 to 20                                                   |
| `1,234`, `3.14`         | one thousand two hundred thirty-four, three point one four |
| `Dr.`, `e.g.`, `&`      | Doctor, for example, and                                   |

### Hindi

Hindi voices already read digits well, including lakh and crore grouping, so digits stay digits. OpenSwar spells out what they misread:

| Written                   | Spoken                             |
| ------------------------- | ---------------------------------- |
| `₹1,50,000`, `Rs. 5 lakh` | 1,50,000 रुपये, 5 लाख रुपये            |
| `50%`                     | 50 प्रतिशत                          |
| `3:30`, `2:30`, `1:30`    | साढ़े 3 बजे, ढाई बजे, डेढ़ बजे            |
| `4:15`, `4:45`, `9:20`    | सवा 4 बजे, पौने 5 बजे, 9 बजकर 20 मिनट |
| `25°C`, `10 km`           | 25 डिग्री सेल्सियस, 10 किलोमीटर       |
| `2026-08-15`, `डॉ.`       | 15 अगस्त 2026, डॉक्टर                |

### Left as written

Plain integers, versions (`1.2.3`), slash dates (`12/04/2026`) and names like `4G` are left to the engine because they are ambiguous. Use a [pronunciation dictionary](/api/pronunciation/) for anything else. Dictionaries apply first, and their phoneme segments are never normalized.
