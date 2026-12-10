# Hanasu Cards

Speaking-first Japanese flash cards for Ben and friends. Static site: `index.html`, `styles.css`, `app.js`, `lessons.js`, `strokes.js`, `kana.js`, `kanji-data.js`, `decks/*.json`, `audio/` (rendered voice clips). No build step, no dependencies, no framework.

## Run

    python3 -m http.server 8787

Open http://localhost:8787. `file://` does not work because the decks load with fetch.

## Design rules (do not undo these)

- Two halves. Study teaches (lessons, and flash cards with English, Japanese, romaji and tip all on one side, no flipping). Review tests. Study is never graded and writes no progress. The rules below about production and confidence are Review's.
- Study, Characters is a tracing pad (glyph left, canvas right, optional faint guide). It was added for a friend who is learning to write. It keeps no ink and no score, and the Kana tab is not to be changed for it. The stroke check there is a hint only (order, direction, rough shape; a miss is wiped and can be retried) and must stay unscored and unsaved. Its tolerances are `STROKE_TOL` in app.js and were set with simulated strokes, not a finger: tune them from real phone use. Stroke order comes from `strokes.js`, which is generated: run `tools/build-strokes.py` (see README, Stroke order) after `kanji-data.js` gains a kanji, never edit it by hand.
- Lessons (`lessons.js`) are text only for now: no audio, no rendered clips. Ben is wary of clip bloat. Lesson examples are not deck cards.
- Group mode was removed on purpose (no use found). Do not bring it back.
- Production only in Review. Typed romaji, never multiple choice or word banks. The one exception is kana Hear mode, where distractors come from the same row or column. Hear mode also has a Show romaji checkbox for when the voice is unclear; it is off again on every card.
- Confidence (Sure / Kinda / No idea) must be chosen before the check. "Sure" and wrong is logged as an overconfident miss.
- Cards are interleaved across decks. A session is every selected card at the chosen level; there is no spaced-repetition scheduling. Ben removed it on purpose.
- Romaji grading: spelling systems unify (Hepburn, Kunrei, macrons, ou/oo, wo/o, final nn). Vowel length is forgiven both ways and the verdict says "read as X". Everything else is strict, including a dropped n. Near misses count as wrong.
- Display romaji through `fmtRomaji()` so the macron setting applies. Deck files stay in ou/uu style.
- Audio: recorded clips in `audio/<voice>/` first, device speech synthesis as the fallback (prefer the Google Japanese voice there; Kyoko barely honours rate). All playback goes through `speak()` / `speakSyllables()`; never call speechSynthesis or the player directly. Slow and Syllables use the `.c.mp3` clip (slow, longer consonants). Every place audio plays gets Play, Slow and Syllables (Syllables only for multi-mora text). Tap-to-hear surfaces use `tapSpeak()`.
- After adding or changing a card, run `tools/render-audio.py --check`, then `tools/render-audio.py` (see README, Voices). A card with no clip silently falls back to the device voice.
- Ben's priority is speaking and listening, not reading or writing. Romaji input, Japanese and romaji both displayed.

## Data

- Card fields: id, level (1 words, 2 phrases, 3 sentences), ja, romaji, en, accept, accept_en, notes, tip, kana, examples. See README.md.
- Every card has a `tip` (parts, register, polite or casual counterpart). Add one for any new card.
- `kanji-data.js` must contain every kanji used in `decks/*.json`. Check with the snippet in README.md after adding cards.
- Progress is localStorage only: `hanasu.progress.v1` (cards), `hanasu.kana.v1`, `hanasu.kanji.v1`, prefs under `hanasu.*`. Those hold this device's own counters. `hanasu.others.v1` holds synced copies from other devices keyed by device id; `hanasu.device.v1` is this device's id.
- Always read progress through `viewProg(kind, id)` (kind c, k, j), which merges own + others. Write only to the own stores, and stamp `last: Date.now()` on every write; the merge uses it to pick the latest answer.
- Sync links: `#sync=<z|p><base64url>`; `encodeSync` / `decodeSync` / `applySync` in app.js. Merge is per-device, per-field max, so it must stay idempotent.

## Offline

`sw.js` caches the shell and decks, network first with cache fallback. Its same-origin fetches use `cache: 'no-cache'` (and `reload` at install) so the host's 10 minute browser cache cannot hold back a deploy; keep that. Voice clips are not handled there: the page stores them itself in `hanasu-audio-v1` (`AUDIO_CACHE` in app.js, `precacheVoice()`), and the service worker leaves any `hanasu-audio-*` cache alone. If existing clips are re-rendered, bump `AUDIO_CACHE` and `VERSION` in tools/render-audio.py together. New files must be listed in SHELL there. Bump CACHE on changes that should clear old entries. Keep the registration path relative (`sw.js`) because the site lives under /hanasu-cards/ on Pages.

## Public repo

The repo is public. Do not mention other products or apps by name in text, comments, or commits. Two exceptions, both licence conditions that must stay in Settings and the README: the voice credit lines (`VOICEVOX:<name>`), and the KanjiVG credit for the stroke order data. `strokes.js` is under CC BY-SA 3.0 and keeps its header.

## Verify

Serve, open in Chrome, and click through the changed mode. Check console for errors. Phone width (400px) must have no horizontal scroll.
