# Wispr Flow — Feature & UI Inventory (research, Dec 2026)

Source: `docs.wisprflow.ai` (index of ~200 articles; ~25 read in full), `wisprflow.ai/features`, `/pricing`, `/privacy`, `/developers`, `/vibe-coding`.
Products: **Flow** (dictation: Mac, Windows, iOS keyboard, Android bubble), **Notetaker** (bot-free meeting notes), **Admin portal** (`admin.wisprflow.ai`).

---

## 1. Dictation core
- Works in any text field (system-wide). 100+ languages; auto-detect; language variants (en-GB/CA, de-CH, zh-Hans/Hant, Cantonese, Hinglish, French punctuation spacing).
- Whisper-level speech works; uses screen context to spell names.
- **Backtrack** ("2pm… actually 3" → 3pm); filler removal; spoken punctuation; auto punctuation from prosody; numbered lists; smart formatting.
- **Auto cleanup** levels: None / Light (default: fillers + grammar) / Medium (+ reword for clarity). URLs, emails, filenames kept verbatim. Undo/Redo AI edit per dictation.
- Session length up to 20 min (iOS keyboard 5 min). Retry failed transcriptions. Paste last / copy last transcript.
- Insertion via accessibility/paste; fallbacks for Citrix/RDP/VDI, WSL/terminals, Outlook, address bars, notification replies, non-QWERTY layouts.
- Voice profile improves at 2k/5k/10k/20k words.

## 2. Hotkeys
Actions: Push-to-talk (hold), Hands-free (toggle; double-tap PTT also enters it), Command Mode, Paste last, Copy last, Cancel, Dismiss, Open Scratchpad, Notetaker, Transform view changes, Polish, Prompt Engineer, custom transforms.
Rules: ≤4 bindings/action, ≤3 keys/combo, modifier or mouse button required; Fn and Caps Lock allowed for PTT; mouse buttons (middle, 4–10); reserved-combo blocklist; per-device, not synced; Reset to default.
Defaults: Mac `fn` / `Ctrl+Opt`; Win `Ctrl+Win`; hands-free `+Space`; Command `Fn+Ctrl` / `Ctrl+Win+Alt`.

## 3. Command Mode
Hold shortcut, speak instruction; operates on selection (replace) or drafts new text at cursor. Examples: make concise, bullets, translate, reply. "Hey Flow" / "ask Perplexity" prefix inside normal dictation. Search hands off to Perplexity/Google/ChatGPT/Claude. Esc cancels. Paid, opt-in under Experimental.

## 4. Transforms (beta)
Built-in **Polish** (rules: concise, reword, reorder, add structure, maintain tone; custom rules; up to 5 writing samples) and **Prompt Engineer**; up to 8 custom transforms with own shortcuts. Works on selection, text box, or last dictation (60s). After-paste toolbar: See changes (diff), retry, re-transform (Turn to list, Translate to English, Empathize), undo, copy, 👍/👎, accept edits. Auto-apply after dictation.

## 5. Styles
Per app category: Personal messages, Work messages, Email, Other (+ AI, Document categories in context awareness). Styles: Formal, Casual, very casual, Excited!. Final period rules in messaging apps. English-only.

## 6. Dictionary & Snippets
- Dictionary: auto-learns from corrections; manual add; misspelling→correction pairs; import (≤3MB/1000 items); search, edit, bulk delete; 60-char fields.
- Snippets: trigger phrase (≤60) → rich-text expansion (≤4000; bold/italic/lists/links); import.
- Team-shared dictionary & snippets; admin sharing policy.

## 7. Context awareness
Reads limited text from active app (accessibility API), optional screenshot, browser site recognition; excludes password fields, banking apps. Toggle in Data & Privacy; org lock.

## 8. Vibe coding
Variable recognition (camelCase, snake_case, CLI commands) via IDE screen-reader mode; **file tagging** in Cursor/Windsurf chat ("tag main.py" → `@main.py`).

## 9. Scratchpad (notes)
Notes with rich formatting (bold/italic/underline/code/lists/checklists/quote/toggle/links/tables), dictate into note, transforms suggestions, version history (50), pin, tabs (≤5), sidebar search, images (10/note), sync, keyboard nav (j/k, c, /). Shareable note links.

## 10. Notetaker (meetings)
Bot-free on-device recording; calendar integration & meeting detection; auto-start; max length; live transcript; dictate during meeting; notepad (hidden / open / side-by-side); Flow Summaries; hub of meetings; Ask Wispr (chat across meetings with citations); sharing (private / team / link; auto-share to attendees); consent notice; import from Granola/Otter/Zoom; folders; menu-bar next meeting; offline recording; exclude from screen capture.

## 11. Hub (desktop app) navigation
Home (history by date, stats, weekly-words card, ⋯ undo/redo AI edit, copy, flag), Insights, Dictionary, Snippets, Style (incl. Auto cleanup), Transforms, Scratchpad, Notetaker, Settings, Help (Talk to support, Help center, Languages, Shortcuts). Menu bar/tray: open, help, support. Theme Light/Dark/System.

**Insights**: WPM, fixes made, total words, usage by category, activity heatmap with streaks, usage level.

## 12. Settings
- **General**: Shortcuts, Microphone, Languages (auto-detect, multi-select), Theme.
- **System**: Launch at login, Show Flow Bar at all times, Notifications (per category), Show in dock (Mac), Scratchpad open behavior, Sound → Mute all audio while dictating.
- **Vibe coding**: Variable recognition (set up), File tagging.
- **Experimental**: Command Mode, Pause music while dictating.
- **Account**: name, email, sign out, delete account.
- **Plans & Billing**: plan, monthly/annual, manage (Stripe), refresh.
- **Data & Privacy**: Improve the model, Dictation cloud storage, local history retention (keep / 24h / never), Context awareness, Sync notes / hard refresh, HIPAA/BAA, data export/deletion requests.
- **Team**: accept/decline invite.
- **Notetaker**: detection, notify, auto-start, max length, stop on call end, hide from screen capture, live transcript, consent notice, notepad view, triple-tap shortcut, link sharing defaults, auto-share.

## 13. Flow Bar (desktop overlay)
States: resting, recording (waveform), processing, error, toast. Draggable, dock to bottom/left/right; follows cursor's display; hide for 1h; click-through when hidden; avoids menu bar/dock/taskbar; language picker; cancel/confirm buttons; "Done. See changes" after transforms; Scratchpad button.

## 14. Mobile
- **iOS**: custom keyboard (globe switch, mic, ✓ insert, 123/ABC), Action Button, Shortcuts app actions, Notes, history with playback/retry/report, onboarding for Full Access.
- **Android**: floating Flow Bubble (tap hands-free, hold PTT, draggable, size/shrink), accessibility-based insertion, banking-app detection, work profiles.

## 15. Onboarding (desktop)
Download → browser sign-in (Google/Apple/Microsoft/SSO/email) → setup questions → privacy choice → permissions (Accessibility, Microphone) → mic test → shortcut test → languages → practice exercises (Slack/Gmail demos) → Hub.

## 16. Teams / admin / compliance
Admin portal: members, departments/teams, cost centers, roles (member/admin/IT admin), domain capture, multiple domains, SAML SSO, SCIM, MDM deployment & update policy, audit logs (+SIEM streaming), usage dashboards & CSV, org-wide privacy/training lock, app blocklist, disable Scratchpad/Transforms, mute policy, connectors policy, HIPAA BAA. SOC 2 Type II, ISO 27001, TLS 1.2+/AES-256.

## 17. Integrations / developer
Remote MCP server (connect Claude/ChatGPT), connectors, Meetings API (enterprise), referral program, student/educator discounts.

## 18. Pricing reference
Free (2,000 words/week desktop), Pro $15 ($12 annual), Growth $23–$33, Enterprise custom. Trials 14 days.
