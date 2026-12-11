---

title: Reader
description: Listen to articles, documents and books in any voice, with the spoken word highlighted.
---

The **Reader** page (`/reader` in the web app) reads text aloud in any installed voice and highlights each word as it is spoken.

## Adding something to read

- **Paste text.** Blank lines separate paragraphs; single line breaks are treated as wrapping. The title defaults to the first line.
- **Import a file.** Supported formats: TXT, Markdown, HTML, Word (`.docx`) and EPUB. Files are parsed in the browser and never uploaded. Markdown markup, code blocks and images are dropped. Headings become their own paragraphs. EPUB chapters follow the book's reading order.

Long paragraphs are split at sentence ends (including the Devanagari danda `।`), so each speech request stays short.

## Listening

| Control                                       | What it does                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Play / Pause (<kbd>Space</kbd>)               | Starts where you left off                                                                                    |
| Previous / Next (<kbd>←</kbd> / <kbd>→</kbd>) | Moves by paragraph                                                                                           |
| Click a word                                  | Reads from that word                                                                                         |
| Voice                                         | Any voice from `/v1/voices`, grouped by language. Changing it mid-paragraph carries on from the current word |
| Speed                                         | 0.75× to 4×, with pitch preserved                                                                            |
| Sleep timer                                   | Stops after 5–60 minutes, or at the end of the current paragraph                                             |
| Bookmark                                      | Saves the paragraph and time; pick one from the bookmarks menu to jump back                                  |

Media keys and lock-screen controls work through the Media Session API.

## How it works

Each paragraph is a separate [`/v1/audio/speech/with-timestamps`](/api/openai-compatible/) request. The response's character `alignment` covers the text as written, so highlighting matches what is on screen even after text normalization or pronunciation aliases. While one paragraph plays, the next one is synthesized, so playback moves on without a gap. Audio for paragraphs well behind the current one is released.

## Where your library is kept

The library (documents, reading position, bookmarks, voice and speed) is stored in your browser's `localStorage`. It is not synced between devices yet. When storage is full, the least recently opened documents are dropped first. If storage is blocked, the page says so and keeps the library only until you leave.

## Not yet supported

PDF and scanned documents (OCR), importing from a URL, offline audio, sync across devices, and different voices for different characters. These are tracked under G2 in the roadmap.
