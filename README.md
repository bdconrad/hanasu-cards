# Hanasu Cards

Speaking-first Japanese flash cards, built to resist test-taking shortcuts.

## Run

Static site. Serve the folder over http (fetch of the deck JSON is blocked on file://):

    python3 -m http.server 8787

Then open http://localhost:8787.

Two halves. **Study** teaches: short text lessons on how Japanese is put together (`lessons.js`), flash cards that show English, Japanese, romaji and the tip on one side with audio, and a Characters pad for tracing kana and kanji (the character on the left, a writing box with a faint guide on the right). Nothing in Study is graded or recorded. **Review** tests: Speak or Listen runs every card in the selected decks at the chosen level, shuffled and interleaved, with the ones you missed last time first. Results live in the browser's localStorage. Export and import them from Settings.

## Why Review is shaped this way

- Typed romaji production only. No multiple choice, no word bank, nothing to eliminate.
- You rate your confidence before the check. "Sure" and wrong is tracked as an overconfident miss and spaced harder.
- Cards from the selected decks are interleaved round-robin, so topic never narrows the answer.
- A random example sentence is shown on reveal, so the same word appears in different contexts over time.
- Near misses count as wrong.
- No spaced-repetition scheduling. Every session is the whole selection; start one whenever you like.
- Listen mode plays Japanese audio with no text. Play, Slow, and Syllables (one mora at a time, then the whole phrase slowly).

## Offline and home screen

`sw.js` is a service worker: network first, cache fallback. After one online visit the whole app, decks included, works offline. `manifest.webmanifest` and `icon.svg` let it be added to a phone home screen as an app. Bump `CACHE` in `sw.js` when you want old cached files cleared.

## Sync between devices

Settings → Make sync link. The link carries this device's progress, compressed, in the URL fragment; nothing goes to a server. Open it on another device (scan the QR with the camera, or Copy / Share) and the two merge. Each device keeps its own counters plus a copy of every other device's, and merging is a per-field max per device, so syncing in either direction or repeating a link never double-counts. When progress outgrows what a QR can hold (~2.9 KB of link), the screen offers the link only. The QR generator is the one outside dependency, loaded from cdnjs only when the sync screen is opened.

## Kana and kanji

The Kana tab has hiragana and katakana charts (basic, dakuten, combinations) with audio on tap and a toggle to hide romaji. Practice modes: Read (see the kana, type the romaji) and Hear (listen, pick the kana from look-alikes in the same row or column). The Kanji tab lists every kanji used in the decks with meaning, on and kun readings, and the deck words it appears in; its practice shows a word in kanji and asks for the romaji. Kanji entries live in `kanji-data.js`; add one there when a new deck word introduces a kanji.

## Levels

Every card has a `level`: 1 for single words and one or two word phrases, 2 for short phrases, 3 for full sentences. The Level picker on Review and on Study's flash cards includes everything at or below the chosen level. A card without a level is bucketed by word count.

## Lessons

`lessons.js` holds a `LESSONS` array. Each lesson has `title`, `summary` and `blocks`. Block types: `{h}` heading, `{p}` paragraph, `{frame, gloss}` a sentence pattern, `{head, table}` a grid, `{ex: [[ja, romaji, en, note]]}` examples, `{trap}` an English habit that does not carry over, `{say: [[en, ja, romaji]]}` say-it-first prompts with the answer folded away. In text, `{romaji}` marks romaji so the macron setting applies and `**bold**` marks emphasis. Lessons are text only: no clips are rendered for them.

## Stroke order

The Characters pad shows each character's strokes as a faint numbered guide, and Stroke order draws them one at a time. With Check on, each stroke you draw is compared with the next expected one for where it starts and ends, which way it runs and its rough shape. A miss is wiped with a hint (wrong direction, or which stroke comes first), and after two misses the stroke is shown. Nothing is scored or saved. Dots and the small circle on ぱ-row kana pass in either direction. The data is `strokes.js`, built from [KanjiVG](https://kanjivg.tagaini.net) (copyright Ulrich Apel) and used under the [Creative Commons Attribution-Share Alike 3.0](https://creativecommons.org/licenses/by-sa/3.0/) licence. `strokes.js` is under that same licence; the rest of the repo is not affected. It holds every kana and every kanji in `kanji-data.js`. To rebuild after adding a kanji, unpack the "main" zip from the KanjiVG releases page and run:

    python3 tools/build-strokes.py /path/to/kanjivg/kanji

## Decks

Plain JSON in `decks/`. List files in `decks/index.json`. Card fields:

    {
      "id": "unique-id",
      "ja": "すみません",
      "romaji": "sumimasen",
      "en": "Excuse me",
      "level": 1,
      "accept": ["optional alternate romaji"],
      "accept_en": ["optional alternate English meanings for Listen mode"],
      "notes": "optional, card-specific remark",
      "tip": "how the phrase is built: parts, register, casual or polite counterpart",
      "kana": "optional reading used for Syllables playback; derived from romaji when absent",
      "examples": [{ "ja": "...", "romaji": "...", "en": "..." }]
    }

Romaji is compared after normalising spelling systems (Hepburn vs Kunrei, macrons vs ou/oo, wo vs o, n' vs nn), so friends can type however they learned. Vowel length is forgiven in both directions: sayonara for sayounara passes, and the verdict shows it read as sayōnara. Everything else, including a dropped n (konichiwa), is strict. A Settings toggle displays romaji with macrons (ō, ū) instead of ou/uu; deck files stay in ou/uu style.

## Voices

Audio comes from recorded clips in `audio/<voice>/`, picked under Settings, Voice. Every card, every kana and every mora has two clips per voice: normal, and a slow one with longer consonants that Slow and Syllables use. The chosen voice is saved on the device for offline use (about 4 MB). "This device's voice" uses the browser's speech synthesis instead, and it also reads anything that has no clip (single kanji on the Kanji tab).

The clips are generated with the VOICEVOX engine and are credited as its terms require: VOICEVOX:四国めたん, VOICEVOX:No.7, VOICEVOX:青山龍星, VOICEVOX:玄野武宏. No.7 is cleared for non-commercial use only.

After adding or changing cards, render again. Start the engine (the `run` binary from a voicevox_engine release, which listens on localhost:50021), then:

    python3 tools/render-audio.py --check   # does the engine read each card the way its romaji says?
    python3 tools/render-audio.py           # render what is new or changed, prune what is unused

If `--check` lists a card, add its id to `READ_AS` in the script with a spelling the engine reads correctly. Needs ffmpeg.
