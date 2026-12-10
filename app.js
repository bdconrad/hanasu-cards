/* Hanasu Cards: speaking-first Japanese flash cards.
   Study teaches (lessons, flash cards with everything shown). Review tests, with these rules baked in:
   - Production only (typed romaji), never multiple choice.
   - Confidence must be committed before the reveal.
   - Cards are interleaved across decks.
   - A random example sentence is shown on reveal so you learn the word, not the sentence.
   - No scheduling. "Sure" + wrong is tracked as an overconfident miss. */

const LS_PROGRESS = 'hanasu.progress.v1';
const LS_SETTINGS = 'hanasu.settings.v1';
const LS_SELECTED = 'hanasu.selected.v1';

const state = {
  decks: [],            // [{id,name,description,cards:[...]}]
  cards: new Map(),     // id -> card (with deckId)
  progress: load(LS_PROGRESS, {}),
  settings: Object.assign({ rate: 0.9, autoplay: true, level: 1, macron: false, voice: 'metan' }, load(LS_SETTINGS, {})),
  selected: new Set(load(LS_SELECTED, [])),
  session: null,
  flash: null,
  chars: null,
};

function load(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
function saveProgress() { save(LS_PROGRESS, state.progress); }
function saveSettings() { save(LS_SETTINGS, state.settings); }
function saveSelected() { save(LS_SELECTED, [...state.selected]); }

/* ---------- romaji normalisation ---------- */
// Both the expected answer and the typed answer go through this, so spelling
// systems (Hepburn vs Kunrei, macrons vs doubled vowels, nn vs n') all compare equal.
function normRomaji(s, lenient = false) {
  // macrons and circumflexes first, before NFD would strip them to plain vowels
  s = (s || '').toLowerCase().replace(/[āâ]/g, 'aa').replace(/[īî]/g, 'ii').replace(/[ūû]/g, 'uu').replace(/[ēê]/g, 'ee').replace(/[ōô]/g, 'oo');
  s = s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  // Kunrei / wapuro variants -> Hepburn
  s = s.replace(/sh[yi]/g, 'sh').replace(/si/g, 'shi').replace(/ti/g, 'chi').replace(/tu/g, 'tsu').replace(/hu/g, 'fu')
       .replace(/zi/g, 'ji').replace(/di/g, 'ji').replace(/du/g, 'zu').replace(/sy/g, 'sh').replace(/ty/g, 'ch').replace(/zy/g, 'j').replace(/jy/g, 'j')
       .replace(/cch/g, 'tch').replace(/wo/g, 'o');
  // long-vowel spellings unify (ou = oo = ō, ei = ee) but length itself is kept: it is phonemic.
  s = s.replace(/ou/g, 'oo').replace(/ei/g, 'ee').replace(/m([bp])/g, 'n$1').replace(/nn(?=[^aiueoy]|$)/g, 'n'); // wapuro final nn = ん
  // lenient form ignores vowel length only; consonants, including n, stay strict
  if (lenient) s = s.replace(/oo/g, 'o').replace(/uu/g, 'u').replace(/aa/g, 'a').replace(/ii/g, 'i').replace(/ee/g, 'e');
  return s;
}
// Display romaji in macron style: ou/oo -> ō, uu -> ū, aa -> ā, ee -> ē. ii stays ii, as in Hepburn.
function toMacron(r) { return (r || '').replace(/ou|oo/g, 'ō').replace(/uu/g, 'ū').replace(/aa/g, 'ā').replace(/ee/g, 'ē').replace(/Ou|Oo/g, 'Ō'); }
function fmtRomaji(r) { return state.settings.macron ? toMacron(r) : r; }
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i), cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) { cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev]; }
  return prev[n];
}
function gradeRomaji(typed, card) {
  const t = normRomaji(typed);
  const targets = [card.romaji, ...(card.accept || [])].map(normRomaji);
  if (!t) return 'bad';
  if (targets.includes(t)) return 'ok';
  if (vowelAssumed(typed, card)) return 'ok';
  const best = Math.min(...targets.map(x => lev(x, t)));
  return best <= 1 && t.length >= 4 ? 'almost' : 'bad';
}
// True when the answer matches except for vowel length: the macron is assumed to be intended.
function vowelAssumed(typed, card) {
  const t = normRomaji(typed), tl = normRomaji(typed, true);
  const alts = [card.romaji, ...(card.accept || [])];
  return !alts.some(x => normRomaji(x) === t) && alts.some(x => normRomaji(x, true) === tl);
}

/* ---------- meaning grading (English, generous) ---------- */
const STOP = new Set(['the','a','an','is','it','i','im','to','of','for','in','on','at','me','my','you','your','do','does','please','and','or','s','that','this','its']);
function enTokens(str) {
  return (str || '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9' ]/g, ' ').replace(/'/g, '')
    .split(/\s+/).filter(w => w && !STOP.has(w))
    .map(w => /^(dont|doesnt|didnt|cant|cannot|no|not|isnt|arent)$/.test(w) ? 'not' : w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w);
}
// Correct if the typed meaning matches any "/"-separated alternative of card.en (or card.accept_en)
// by token overlap: every typed content word appears in the alternative, or at least half of the alternative's words were typed.
function gradeMeaning(typed, card) {
  const t = enTokens(typed); if (!t.length) return null;
  const alts = [...String(card.en).split('/'), ...(card.accept_en || [])].map(enTokens).filter(a => a.length);
  return alts.some(a => { const hit = t.filter(w => a.includes(w)).length; return hit === t.length || hit / a.length >= 0.5; }) ? 'ok' : 'bad';
}

/* ---------- speech ----------
   Two sources. Rendered clips in audio/<voice>/ (made by tools/render-audio.py) when a rendered voice is
   picked and the text has a clip; the device's speech synthesis for everything else. Each text has a normal
   clip and a "clear" clip (slow, longer consonants). Slow and Syllables use the clear one. */
const AUDIO_CACHE = 'hanasu-audio-v1'; // bump with VERSION in tools/render-audio.py
const SILENCE = 'data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
let audioIndex = null; // { v, voices: [{id, name, credit}], clips: { text: key } }
let jaVoice = null;
function pickVoice() {
  const voices = speechSynthesis.getVoices().filter(v => /^ja/i.test(v.lang));
  // Google's voice honours the rate setting; Apple's Kyoko barely does.
  jaVoice = voices.find(v => /Google 日本語/.test(v.name)) || voices.find(v => /Kyoko|O-ren|Otoya/.test(v.name)) || voices[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
let speakToken = 0;
function utter(text, rate) {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP'; if (jaVoice) u.voice = jaVoice; u.rate = rate;
  return u;
}

// One shared player. Phones only let a page start audio from a tap, so the first tap or key press plays a
// silent clip on it; after that it can be started from code (auto-play on reveal, Syllables steps).
const player = new Audio();
let playerDone = null;
const unlockPlayer = () => { if (!player.src) { player.src = SILENCE; player.play().catch(() => {}); } };
addEventListener('pointerdown', unlockPlayer, { once: true, capture: true });
addEventListener('keydown', unlockPlayer, { once: true, capture: true });
function stopAudio() {
  speakToken++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  player.pause();
  if (playerDone) { const d = playerDone; playerDone = null; d(); }
}
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const wait = ms => new Promise(r => setTimeout(r, ms));
const toHira = s => s.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
function renderedVoice() { const v = state.settings.voice; return audioIndex && audioIndex.voices.some(x => x.id === v) ? v : null; }
function clipUrl(text, clear) {
  const v = renderedVoice(); if (!v) return null;
  const key = audioIndex.clips[text] || audioIndex.clips[toHira(text)];
  return key ? `audio/${v}/${key}${clear ? '.c' : ''}.mp3` : null;
}
// Clips are read from the audio cache, or fetched and stored there, and played as blobs.
const blobUrls = new Map();
async function clipBlobUrl(url) {
  if (blobUrls.has(url)) return blobUrls.get(url);
  let cache = null, res = null;
  try { cache = await caches.open(AUDIO_CACHE); res = await cache.match(url); } catch {}
  if (!res) { res = await fetch(url); if (!res.ok) throw new Error('clip'); if (cache) cache.put(url, res.clone()).catch(() => {}); }
  const u = URL.createObjectURL(await res.blob()); blobUrls.set(url, u); return u;
}
function playUrl(src, rate, token) {
  return new Promise((res, rej) => {
    if (token !== speakToken) return res();
    playerDone = res;
    player.onended = () => { if (playerDone === res) playerDone = null; res(); };
    player.onerror = () => rej(new Error('audio'));
    player.src = src; player.defaultPlaybackRate = rate; player.playbackRate = rate;
    player.play().catch(e => { if (token === speakToken) rej(e); else res(); });
  });
}
// The rate setting scales clips too. The clear clip is already slow, so it plays as rendered at the default 0.9.
const clipRate = clear => clear ? clamp(state.settings.rate / 0.9, 0.6, 1.3) : clamp(state.settings.rate, 0.5, 1.3);
function deviceSpeak(text, rate) { if ('speechSynthesis' in window) speechSynthesis.speak(utter(text, rate)); }
function speak(text, slow = false) {
  stopAudio(); const token = speakToken;
  const device = () => { if (token === speakToken) deviceSpeak(text, slow ? Math.max(0.5, state.settings.rate * 0.6) : state.settings.rate); };
  const url = clipUrl(text, slow);
  if (!url) return device();
  clipBlobUrl(url).then(src => playUrl(src, clipRate(slow), token)).catch(device);
}
// Mora by mora, with a gap between each and a longer gap between words, then the whole phrase slowly.
function speakSyllables(card) {
  stopAudio(); const token = speakToken;
  const words = (card.kana || romajiToKana(card.romaji)).split(' ').filter(Boolean);
  const steps = [];
  words.forEach((w, wi) => { splitMorae(w).forEach(m => steps.push({ text: m, gap: 160 })); if (wi < words.length - 1) steps[steps.length - 1].gap = 450; });
  steps[steps.length - 1].gap = 700;
  steps.push({ text: card.ja, gap: 0, whole: true });
  const device = () => {
    if (!('speechSynthesis' in window)) return;
    let i = 0;
    const next = () => {
      if (token !== speakToken || i >= steps.length) return;
      const st = steps[i++], u = utter(st.text, st.whole ? Math.max(0.5, state.settings.rate * 0.7) : 0.85);
      u.onend = () => setTimeout(next, st.gap); u.onerror = () => setTimeout(next, st.gap);
      speechSynthesis.speak(u);
    };
    next();
  };
  const urls = steps.map(st => clipUrl(st.text, true));
  if (!urls.every(Boolean)) return device();
  // Clips carry their own short silence at each end, so the gaps between them are shorter.
  Promise.all(urls.map(clipBlobUrl)).then(async srcs => {
    for (let i = 0; i < srcs.length && token === speakToken; i++) {
      await playUrl(srcs[i], steps[i].whole ? clipRate(true) : 1, token);
      if (token === speakToken) await wait(Math.max(40, steps[i].gap - 120));
    }
  }).catch(() => { if (token === speakToken) device(); });
}

/* ---------- rendered voices: index and offline copy ---------- */
async function loadAudioIndex() {
  try { const r = await fetch('audio/index.json'); if (r.ok) audioIndex = await r.json(); } catch {}
}
// Store every clip of the picked voice so it plays offline. Clips already stored are skipped.
let precacheRun = 0;
async function precacheVoice(onProgress) {
  const v = renderedVoice(), run = ++precacheRun;
  if (!v || !('caches' in window)) return;
  for (const k of await caches.keys()) if (k.startsWith('hanasu-audio-') && k !== AUDIO_CACHE) caches.delete(k);
  const cache = await caches.open(AUDIO_CACHE);
  const have = new Set((await cache.keys()).map(r => new URL(r.url).pathname));
  const urls = [...new Set(Object.values(audioIndex.clips))].flatMap(k => [`audio/${v}/${k}.mp3`, `audio/${v}/${k}.c.mp3`]);
  const todo = urls.filter(u => !have.has(new URL(u, location.href).pathname));
  let done = urls.length - todo.length, failed = 0;
  const report = () => { if (onProgress && run === precacheRun) onProgress(done, urls.length, failed, todo.length === 0); };
  report();
  const worker = async () => {
    while (todo.length && run === precacheRun) {
      const u = todo.pop();
      try { const r = await fetch(u); if (!r.ok) throw new Error('clip'); await cache.put(u, r); done++; } catch { failed++; }
      report();
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

// A Play / Slow / Syllables row for any Japanese text. Pass a card (romaji or kana) to enable Syllables.
function audioButtons(ja, card) {
  const row = el('<div class="audio-row"></div>');
  const add = (label, fn) => { const b = el(`<button type="button">${label}</button>`); b.onclick = fn; row.append(b); };
  add('▶ Play', () => speak(ja)); add('▶ Slow', () => speak(ja, true));
  if (card) add('▶ Syllables', () => speakSyllables(card));
  return row;
}

/* ---------- romaji -> kana (for syllable playback) ---------- */
const KANA = {
  a:'あ',i:'い',u:'う',e:'え',o:'お',
  ka:'か',ki:'き',ku:'く',ke:'け',ko:'こ',ga:'が',gi:'ぎ',gu:'ぐ',ge:'げ',go:'ご',
  sa:'さ',shi:'し',si:'し',su:'す',se:'せ',so:'そ',za:'ざ',ji:'じ',zi:'じ',zu:'ず',ze:'ぜ',zo:'ぞ',
  ta:'た',chi:'ち',ti:'ち',tsu:'つ',tu:'つ',te:'て',to:'と',da:'だ',di:'ぢ',du:'づ',de:'で',do:'ど',
  na:'な',ni:'に',nu:'ぬ',ne:'ね',no:'の',
  ha:'は',hi:'ひ',fu:'ふ',hu:'ふ',he:'へ',ho:'ほ',ba:'ば',bi:'び',bu:'ぶ',be:'べ',bo:'ぼ',pa:'ぱ',pi:'ぴ',pu:'ぷ',pe:'ぺ',po:'ぽ',
  ma:'ま',mi:'み',mu:'む',me:'め',mo:'も',ya:'や',yu:'ゆ',yo:'よ',ra:'ら',ri:'り',ru:'る',re:'れ',ro:'ろ',wa:'わ',wo:'を',
  kya:'きゃ',kyu:'きゅ',kyo:'きょ',gya:'ぎゃ',gyu:'ぎゅ',gyo:'ぎょ',sha:'しゃ',shu:'しゅ',sho:'しょ',sya:'しゃ',syu:'しゅ',syo:'しょ',
  ja:'じゃ',ju:'じゅ',jo:'じょ',jya:'じゃ',jyu:'じゅ',jyo:'じょ',zya:'じゃ',zyu:'じゅ',zyo:'じょ',cha:'ちゃ',chu:'ちゅ',cho:'ちょ',tya:'ちゃ',tyu:'ちゅ',tyo:'ちょ',
  nya:'にゃ',nyu:'にゅ',nyo:'にょ',hya:'ひゃ',hyu:'ひゅ',hyo:'ひょ',bya:'びゃ',byu:'びゅ',byo:'びょ',pya:'ぴゃ',pyu:'ぴゅ',pyo:'ぴょ',
  mya:'みゃ',myu:'みゅ',myo:'みょ',rya:'りゃ',ryu:'りゅ',ryo:'りょ',
  fa:'ふぁ',fi:'ふぃ',fe:'ふぇ',fo:'ふぉ',ti_:'てぃ',di_:'でぃ',du_:'どぅ',we:'うぇ',wi:'うぃ',va:'ゔぁ',vi:'ゔぃ',vu:'ゔ',ve:'ゔぇ',vo:'ゔぉ',she:'しぇ',je:'じぇ',che:'ちぇ',tsa:'つぁ',tse:'つぇ',tso:'つぉ',
};
// Tokenise romaji into [{r, k}] pairs, one kana unit each. Spaces become {r:' ', k:' '}.
function romajiTokens(r) {
  let s = (r || '').toLowerCase().replace(/ā/g, 'aa').replace(/ī/g, 'ii').replace(/ū/g, 'uu').replace(/ē/g, 'ee').replace(/ō/g, 'ou').replace(/[^a-z' ]/g, '');
  const out = [];
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === ' ') { out.push({ r: ' ', k: ' ' }); i++; continue; }
    if (c === "'") { i++; continue; }
    if (c === 'n' && !/[aiueoy]/.test(s[i + 1] || '')) { out.push({ r: 'n', k: 'ん' }); i++; continue; }
    if (/[kstpcgzjdbfrhm]/.test(c) && (s[i + 1] === c || (c === 't' && s.slice(i, i + 3) === 'tch'))) { out.push({ r: c, k: 'っ' }); i++; continue; }
    let hit = null;
    for (const len of [3, 2, 1]) { const k = s.slice(i, i + len); if (KANA[k]) { hit = [KANA[k], len]; break; } }
    if (hit) { out.push({ r: s.slice(i, i + hit[1]), k: hit[0] }); i += hit[1]; } else { out.push({ r: c, k: c }); i++; }
  }
  return out;
}
function romajiToKana(r) { return romajiTokens(r).map(t => t.k).join(''); }
// Group tokens into morae for display: っ joins the next unit; with macrons on, a lengthening vowel joins the previous unit.
function moraePairs(r, macron) {
  const toks = romajiTokens(r), out = [];
  for (const t of toks) {
    const prev = out[out.length - 1];
    if (prev && prev.k.endsWith('っ') && t.k !== ' ') { prev.r += t.r; prev.k += t.k; continue; }
    if (macron && prev && /^[aeiou]$/.test(t.r) && prev.k !== ' ' && (prev.r.endsWith('o') && /[ou]/.test(t.r) || prev.r.endsWith(t.r) && t.r !== 'i')) { prev.r = toMacron(prev.r + t.r); prev.k += t.k; continue; }
    out.push({ r: t.r, k: t.k });
  }
  return out;
}
// One mora per element. Small y-kana attach to the previous; っ attaches to the following mora; ー attaches to the previous.
function splitMorae(kana) {
  const out = [];
  for (const ch of kana) {
    if (/[ゃゅょぁぃぅぇぉャュョァィゥェォー]/.test(ch) && out.length) out[out.length - 1] += ch;
    else if (out.length && /[っッ]$/.test(out[out.length - 1])) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/* ---------- multi-device merge view ----------
   Each device keeps its own counters (state.progress, kanaProg, kanjiProg) and a copy of every other
   device's counters it has synced (others). Counters only grow, so merging is a per-field max per device:
   idempotent, any direction, any order. Displays read the merged view through viewProg(). */
const DEVICE = (() => { let d = load('hanasu.device.v1', null); if (!d) { d = Math.random().toString(36).slice(2, 8); save('hanasu.device.v1', d); } return d; })();
const others = load('hanasu.others.v1', {}); // deviceId -> { c:{id:entry}, k:{...}, j:{...}, t: minutes }
const MIN0 = Date.UTC(2026, 0, 1); const toMin = ms => ms ? Math.round((ms - MIN0) / 60000) : 0; const fromMin = m => m ? MIN0 + m * 60000 : 0;
function mergeEntries(list) {
  const out = { seen: 0, correct: 0, lapses: 0, overconf: 0, last: 0, lastCorrect: null };
  for (const e of list) if (e && e.seen) {
    out.seen += e.seen; out.correct += e.correct || 0; out.lapses += e.lapses || 0; out.overconf += e.overconf || 0;
    if ((e.last || 0) >= out.last) { out.last = e.last || 0; out.lastCorrect = e.lastCorrect; }
  }
  return out.seen ? out : null;
}
function ownStore(kind) { return kind === 'c' ? state.progress : kind === 'k' ? kanaProg : kanjiProg; }
function viewProg(kind, id) {
  const own = ownStore(kind)[id];
  const rest = Object.values(others).map(d => d[kind] && d[kind][id]).filter(Boolean);
  if (!rest.length) return own && own.seen ? own : null;
  return mergeEntries([own, ...rest]);
}
function syncedDeviceCount() { return Object.keys(others).length; }

// Payload: { v, d: { deviceId: { c, k, j, t } } } with entries packed as [seen, correct, lapses, overconf, lastMin, lastCorrect].
const packEntry = e => { const a = [e.seen || 0, e.correct || 0, e.lapses || 0, e.overconf || 0, toMin(e.last), e.lastCorrect ? 1 : 0]; while (a.length > 1 && !a[a.length - 1]) a.pop(); return a; };
const unpackEntry = a => ({ seen: a[0] || 0, correct: a[1] || 0, lapses: a[2] || 0, overconf: a[3] || 0, last: fromMin(a[4] || 0), lastCorrect: !!a[5] });
const packStore = st => Object.fromEntries(Object.entries(st).filter(([, e]) => e && e.seen).map(([id, e]) => [id, packEntry(e)]));
function syncPayload() {
  const d = {};
  for (const [id, o] of Object.entries(others)) d[id] = { c: packStore(o.c || {}), k: packStore(o.k || {}), j: packStore(o.j || {}), t: o.t || 0 };
  d[DEVICE] = { c: packStore(state.progress), k: packStore(kanaProg), j: packStore(kanjiProg), t: toMin(Date.now()) };
  return { v: 1, d };
}
const b64u = { enc: bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), dec: str => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) };
async function encodeSync() {
  const json = JSON.stringify(syncPayload()), bytes = new TextEncoder().encode(json);
  if ('CompressionStream' in window) { const cs = new CompressionStream('deflate-raw'); const w = cs.writable.getWriter(); w.write(bytes); w.close(); return 'z' + b64u.enc(new Uint8Array(await new Response(cs.readable).arrayBuffer())); }
  return 'p' + b64u.enc(bytes);
}
async function decodeSync(str) {
  const bytes = b64u.dec(str.slice(1));
  if (str[0] === 'z') { if (!('DecompressionStream' in window)) throw new Error('This browser cannot read compressed sync links.'); const ds = new DecompressionStream('deflate-raw'); const w = ds.writable.getWriter(); w.write(bytes); w.close(); return JSON.parse(await new Response(ds.readable).text()); }
  return JSON.parse(new TextDecoder().decode(bytes));
}
// Per-field max merge of one packed store into an unpacked store. Returns how many entries changed.
function absorb(target, packed) {
  let changed = 0;
  for (const [id, a] of Object.entries(packed || {})) {
    const inc = unpackEntry(a), cur = target[id];
    if (!cur) { target[id] = inc; changed++; continue; }
    let c = false;
    for (const f of ['seen', 'correct', 'lapses', 'overconf']) if ((inc[f] || 0) > (cur[f] || 0)) { cur[f] = inc[f]; c = true; }
    if ((inc.last || 0) > (cur.last || 0)) { cur.last = inc.last; cur.lastCorrect = inc.lastCorrect; c = true; }
    if (c) changed++;
  }
  return changed;
}
function applySync(payload) {
  if (!payload || payload.v !== 1 || !payload.d) throw new Error('Not a sync link.');
  const result = { devices: 0, cards: 0, kana: 0, kanji: 0 };
  for (const [dev, data] of Object.entries(payload.d)) {
    if (dev === DEVICE) { result.cards += absorb(state.progress, data.c); result.kana += absorb(kanaProg, data.k); result.kanji += absorb(kanjiProg, data.j); continue; }
    const o = others[dev] || (others[dev] = { c: {}, k: {}, j: {}, t: 0 });
    result.cards += absorb(o.c, data.c); result.kana += absorb(o.k, data.k); result.kanji += absorb(o.j, data.j);
    o.t = Math.max(o.t || 0, data.t || 0); result.devices++;
  }
  saveProgress(); saveKana(); saveKanji(); save('hanasu.others.v1', others);
  return result;
}

/* ---------- progress (lightweight; no scheduling) ---------- */
function prog(id) {
  return state.progress[id] || (state.progress[id] = { seen: 0, correct: 0, lapses: 0, overconf: 0, lastCorrect: null, last: null });
}
function missedLast(id) { const p = viewProg('c', id); return !!p && p.lastCorrect === false; }
function record(id, correct, conf) {
  const p = prog(id); p.seen++; p.last = Date.now(); p.lastCorrect = correct;
  if (correct) p.correct++; else { p.lapses++; if (conf === 'sure') p.overconf++; }
  saveProgress();
}

/* ---------- decks ---------- */
async function loadDecks() {
  const index = await (await fetch('decks/index.json')).json();
  const decks = await Promise.all(index.map(async f => {
    const d = await (await fetch('decks/' + f)).json();
    d.file = f; d.cards.forEach(c => { c.deckId = d.id; state.cards.set(c.id, c); }); return d;
  }));
  state.decks = decks;
  if (!state.selected.size) { decks.slice(0, 2).forEach(d => state.selected.add(d.id)); saveSelected(); }
}
const LEVELS = [[1, 'Basics', 'single words, 1–2 word phrases'], [2, 'Phrases', 'short phrases'], [3, 'Sentences', 'full sentences'], [0, 'All', 'everything']];
function cardLevel(c) { return c.level || (c.romaji.split(' ').length <= 2 ? 1 : c.romaji.split(' ').length <= 4 ? 2 : 3); }
function inLevel(c) { const L = state.settings.level; return !L || cardLevel(c) <= L; }
function selectedCards() { return state.decks.filter(d => state.selected.has(d.id)).flatMap(d => d.cards).filter(inLevel); }
function levelPicker(container, onChange) {
  container.replaceChildren(...LEVELS.map(([v, name, desc]) => {
    const b = el(`<button type="button" class="${state.settings.level === v ? 'on' : ''}" aria-pressed="${state.settings.level === v}">${name}<span>${desc}</span></button>`);
    b.onclick = () => { state.settings.level = v; saveSettings(); levelPicker(container, onChange); onChange && onChange(); };
    return b;
  }));
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// Round-robin across decks so consecutive cards come from different topics.
function interleave(cards) {
  const byDeck = new Map();
  shuffle(cards).forEach(c => { (byDeck.get(c.deckId) || byDeck.set(c.deckId, []).get(c.deckId)).push(c); });
  const lists = [...byDeck.values()], out = [];
  while (lists.some(l => l.length)) for (const l of lists) if (l.length) out.push(l.shift());
  return out;
}
// Every selected card, every session. Cards you missed last time come first; the rest are shuffled and interleaved across decks.
function buildQueue() {
  const pool = selectedCards();
  return [...interleave(pool.filter(c => missedLast(c.id))), ...interleave(pool.filter(c => !missedLast(c.id)))];
}

// Placeholder examples for the inputs, never the card being asked.
const PLACEHOLDERS = [['sumimasen', 'excuse me'], ['arigatou gozaimasu', 'thank you'], ['mizu', 'water'], ['eki', 'station'], ['oishii', 'delicious'], ['ikura desu ka', 'how much'], ['wakarimasen', 'I don\'t understand'], ['konnichiwa', 'hello'], ['migi', 'right'], ['kudasai', 'please give me']];
function placeholderFor(card) {
  const pool = PLACEHOLDERS.filter(([r, e]) => normRomaji(r, true) !== normRomaji(card.romaji, true) && enTokens(e).join(' ') !== enTokens(card.en.split('/')[0]).join(' '));
  return pool[Math.floor(Math.random() * pool.length)];
}

// Reveal strip: kana over romaji, one underlined segment per mora. Click a segment to hear it.
function renderMorae(container, card) {
  const kataOnly = /^[\u30a0-\u30ff\s]+$/.test(card.ja);
  const pairs = moraePairs(card.kana || card.romaji, state.settings.macron);
  container.replaceChildren(...pairs.map((m, i) => {
    if (m.k === ' ') return el('<span class="gap"></span>');
    const k = kataOnly ? m.k.replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60)) : m.k;
    const b = el(`<button type="button" class="mora ${i % 2 ? 'b' : 'a'}" aria-label="${esc(k)} ${esc(m.r)}"><span class="k">${esc(k)}</span><span class="r">${esc(m.r)}</span></button>`);
    b.onclick = () => tapSpeak(k);
    return b;
  }));
}

/* ---------- view plumbing ---------- */
const view = document.getElementById('view');
function tpl(id) { return document.getElementById(id).content.firstElementChild.cloneNode(true); }
function render(node, nav) {
  stopAudio();
  view.replaceChildren(node);
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.nav === nav));
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-nav]'); if (!b) return;
  ({ learn: () => showLearn(), home: showHome, browse: showBrowse, settings: showSettings, kana: () => showKana() })[b.dataset.nav]();
});
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

function deckGrid(container, onChange) {
  container.replaceChildren(...state.decks.map(d => {
    const cards = d.cards.filter(inLevel);
    const missed = cards.filter(c => missedLast(c.id)).length;
    const b = el(`<button type="button" class="deck ${state.selected.has(d.id) ? 'on' : ''}" aria-pressed="${state.selected.has(d.id)}">
      <strong>${esc(d.name)}</strong><span>${cards.length} cards${missed ? ' · ' + missed + ' missed' : ''}</span></button>`);
    b.onclick = () => { state.selected.has(d.id) ? state.selected.delete(d.id) : state.selected.add(d.id); saveSelected(); b.classList.toggle('on'); b.setAttribute('aria-pressed', state.selected.has(d.id)); onChange && onChange(); };
    return b;
  }));
}
function statBox(b, label) { return `<div class="stat"><b>${b}</b><span>${label}</span></div>`; }

/* ---------- home ---------- */
function showHome() {
  const n = tpl('t-home');
  const stats = n.querySelector('[data-stats]');
  const refresh = () => {
    const pool = selectedCards(), views = pool.map(c => viewProg('c', c.id)).filter(Boolean);
    const missed = pool.filter(c => missedLast(c.id)).length;
    const over = views.reduce((s, p) => s + (p.overconf || 0), 0);
    const tries = views.reduce((s, p) => s + p.seen, 0), right = views.reduce((s, p) => s + p.correct, 0), seen = views;
    stats.innerHTML = statBox(pool.length, 'cards in a session') + statBox(missed, 'missed last time')
      + statBox(tries ? Math.round(100 * right / tries) + '%' : '–', 'accuracy') + statBox(over, 'overconfident misses');
  };
  const grid = n.querySelector('[data-deck-grid]');
  deckGrid(grid, refresh); refresh();
  levelPicker(n.querySelector('[data-levels]'), () => { deckGrid(grid, refresh); refresh(); });
  n.querySelectorAll('[data-start]').forEach(b => b.onclick = () => startSession(b.dataset.start));
  render(n, 'home');
}

/* ---------- study session ---------- */
function startSession(mode) {
  const queue = buildQueue();
  if (!queue.length) { alert('No cards in the selected decks at this level. Pick another deck or a higher level.'); return; }
  state.session = { mode, queue, total: queue.length, done: 0, results: [], missed: [] };
  nextCard();
}
function nextCard() {
  const s = state.session;
  if (!s.queue.length) return showSummary();
  const card = s.queue.shift(); s.current = card;
  const n = tpl('t-study');
  const q = sel => n.querySelector(sel);
  q('[data-bar]').style.width = Math.round(100 * s.done / s.total) + '%';
  q('[data-counter]').textContent = `${s.done + 1} of ${s.total}`;
  q('[data-mode-label]').textContent = s.mode === 'speak' ? 'Speak' : 'Listen';
  const prompt = q('[data-prompt]');
  if (s.mode === 'speak') {
    prompt.innerHTML = `${esc(card.en)}<span class="hint">Say it out loud first. Then type it.</span>`;
    q('[data-conf-label]').textContent = 'Before you check: how sure are you?';
  } else {
    prompt.innerHTML = `<span class="hint">Listen. Type the romaji of what you heard, and decide whether you know what it means.</span>`;
    q('[data-audio-row]').hidden = false;
    q('[data-conf-label]').textContent = 'Do you know what it means?';
    q('[data-meaning-field]').hidden = false;
    setTimeout(() => speak(card.ja), 300);
  }
  n.querySelectorAll('[data-play]').forEach(b => b.onclick = () => speak(card.ja));
  n.querySelectorAll('[data-play-slow]').forEach(b => b.onclick = () => speak(card.ja, true));
  n.querySelectorAll('[data-play-syl]').forEach(b => b.onclick = () => speakSyllables(card));

  const form = q('[data-answer-form]'), input = q('[data-input]'), submit = q('[data-submit]');
  const [phR, phE] = placeholderFor(card); input.placeholder = 'e.g. ' + fmtRomaji(phR); q('[data-meaning]').placeholder = 'e.g. ' + phE;
  const ready = () => { submit.disabled = !(input.value.trim() && form.conf.value); };
  input.oninput = ready; form.querySelectorAll('input[name=conf]').forEach(r => r.onchange = ready);
  setTimeout(() => input.focus(), 50);

  form.onsubmit = ev => {
    ev.preventDefault();
    const conf = form.conf.value, g = gradeRomaji(input.value, card);
    const meaningTyped = s.mode === 'listen' ? q('[data-meaning]').value : '';
    const mg = s.mode === 'listen' ? gradeMeaning(meaningTyped, card) : null; // null = left blank
    const correct = g === 'ok' && mg !== 'bad';
    record(card.id, correct, conf);
    s.done++; s.results.push({ id: card.id, correct, conf, g });
    if (!correct) {
      s.missed.push({ card, conf, typed: input.value + (mg === 'bad' ? ` / meaning: ${meaningTyped}` : '') });
      // Re-queue a few cards later in the same session.
      const at = Math.min(s.queue.length, 3 + Math.floor(Math.random() * 3));
      s.queue.splice(at, 0, card); s.total++;
    }
    form.hidden = true; q('[data-audio-row]').hidden = true;
    const r = q('[data-result]'); r.hidden = false;
    const v = q('[data-verdict]');
    v.className = 'verdict ' + (correct ? 'ok' : g === 'bad' ? 'bad' : 'almost');
    const meaningNote = mg === 'ok' ? ` Meaning “${esc(meaningTyped)}” matched.` : mg === 'bad' ? ` Meaning “${esc(meaningTyped)}” did not match.` : '';
    const vowelNote = g === 'ok' && vowelAssumed(input.value, card) ? ` You typed “${esc(input.value)}”, read as ${esc(toMacron(card.romaji))}. Long vowel.` : '';
    v.innerHTML = g === 'ok' && correct ? 'Correct' + `<small>${mg === 'ok' ? 'Heard it and knew it.' : ''}${vowelNote}${conf === 'none' ? ' You said no idea. Counted, but spaced short.' : ''}</small>`
      : g === 'ok' ? `Heard it right, but the meaning was off.<small>${vowelNote}${meaningNote}${conf === 'sure' ? ' You were sure. That is the one to pay attention to.' : ''}</small>`
      : g === 'almost' ? `Almost, but no.<small>You typed “${esc(input.value)}”. Close counts as wrong here on purpose.${meaningNote}</small>`
      : `Wrong.<small>You typed “${esc(input.value)}”.${meaningNote}${conf === 'sure' ? ' You were sure. That is the one to pay attention to.' : ''}</small>`;
    q('[data-ja]').textContent = card.ja;
    q('[data-romaji]').textContent = fmtRomaji(card.romaji);
    q('[data-en]').textContent = card.en;
    q('[data-notes]').textContent = card.notes || '';
    q('[data-tip]').hidden = !card.tip; q('[data-tip-text]').textContent = card.tip || '';
    renderMorae(q('[data-morae]'), card);
    const ex = card.examples && card.examples.length ? card.examples[Math.floor(Math.random() * card.examples.length)] : null;
    q('[data-example]').innerHTML = ex ? `<div class="ja">${esc(ex.ja)}</div><div class="romaji">${esc(fmtRomaji(ex.romaji))}</div><div class="en">${esc(ex.en)}</div>` : '';
    if (state.settings.autoplay) speak(ex && s.mode === 'speak' ? card.ja : card.ja);
    const next = q('[data-next]'); next.onclick = nextCard; next.focus();
  };
  render(n, 'home');
}
function showSummary() {
  const s = state.session, n = tpl('t-summary');
  const right = s.results.filter(r => r.correct).length, over = s.results.filter(r => !r.correct && r.conf === 'sure').length;
  n.querySelector('[data-summary]').innerHTML = statBox(s.results.length, 'answers') + statBox(right, 'correct') + statBox(s.results.length - right, 'wrong') + statBox(over, 'sure but wrong');
  const m = n.querySelector('[data-missed]');
  const seen = new Set();
  s.missed.forEach(({ card, conf, typed }) => { if (seen.has(card.id)) return; seen.add(card.id);
    m.append(el(`<div class="item"><div class="ja">${esc(card.ja)} <span class="r">${esc(fmtRomaji(card.romaji))}</span></div><div>${esc(card.en)}</div><div class="tag">${conf === 'sure' ? 'overconfident · ' : ''}you typed “${esc(typed)}”</div></div>`)); });
  if (s.missed.length) m.prepend(el('<h2>Missed this session</h2>'));
  state.session = null;
  render(n, 'home');
}

/* ---------- study: lessons and flash cards (input only, nothing here is graded or recorded) ---------- */
const learnPrefs = Object.assign({ tab: 'lessons' }, load('hanasu.learn.v1', {}));
function showLearn(tab) {
  if (tab) { learnPrefs.tab = tab; save('hanasu.learn.v1', learnPrefs); }
  const n = tpl('t-learn'), body = n.querySelector('[data-learn-body]');
  n.querySelectorAll('[data-ltab]').forEach(b => { b.classList.toggle('on', b.dataset.ltab === learnPrefs.tab); b.onclick = () => showLearn(b.dataset.ltab); });
  if (learnPrefs.tab === 'cards') {
    body.append(el('<p class="muted">Everything on one side: English, Japanese, romaji and how it works. Read it, hear it, say it. Nothing is graded here.</p>'));
    const grid = el('<div class="deck-grid"></div>'), levels = el('<div class="levels"></div>'), go = el('<button class="primary" type="button"></button>');
    const refresh = () => { const c = selectedCards().length; go.textContent = c ? `Start, ${c} cards` : 'Pick a deck'; go.disabled = !c; };
    deckGrid(grid, refresh); levelPicker(levels, () => { deckGrid(grid, refresh); refresh(); }); refresh();
    const mix = el(`<label class="field check"><input type="checkbox" ${learnPrefs.shuffle ? 'checked' : ''}><span>Shuffle. Off keeps each deck in its own order.</span></label>`);
    mix.querySelector('input').onchange = ev => { learnPrefs.shuffle = ev.target.checked; save('hanasu.learn.v1', learnPrefs); };
    go.onclick = () => { const cards = selectedCards(); state.flash = { cards: learnPrefs.shuffle ? shuffle(cards) : cards, i: 0 }; flashCard(); };
    body.append(grid, el('<h2>Level</h2>'), levels, mix, go);
  } else if (learnPrefs.tab === 'chars') {
    const P = learnPrefs; P.charScript = P.charScript || 'hira'; P.charGroups = P.charGroups || ['basic'];
    body.append(el('<p class="muted">The character on the left, a box to write in on the right. Watch the stroke order, trace over the faint guide, then turn the guide off and write it from memory. Each stroke is checked for order and direction as a hint; nothing is scored or saved.</p>'));
    const form = el(`<form>
      <fieldset class="confidence"><legend>Script</legend>${[['hira', 'Hiragana'], ['kata', 'Katakana'], ['kanji', 'Kanji']].map(([v, l]) => `<label><input type="radio" name="s" value="${v}" ${P.charScript === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</fieldset>
      <fieldset class="confidence" data-groups><legend>Groups</legend>${Object.keys(KANA_ROWS).map(g => `<label><input type="checkbox" name="g" value="${g}" ${P.charGroups.includes(g) ? 'checked' : ''}><span>${GROUP_NAMES[g]}</span></label>`).join('')}</fieldset>
      <label class="field check"><input type="checkbox" name="mix" ${P.charShuffle ? 'checked' : ''}><span>Shuffle. Off keeps chart order.</span></label>
      <button class="primary" type="submit"></button></form>`);
    const items = () => {
      if (P.charScript === 'kanji') { const used = new Set(state.decks.flatMap(d => d.cards).flatMap(c => c.ja.match(/[一-鿿]/g) || [])); return Object.keys(KANJI).filter(k => used.has(k)).map(k => ({ g: k, sub: KANJI[k][0], more: [KANJI[k][1], KANJI[k][2]].filter(Boolean).join(' · ') })); }
      return KANA_CELLS.filter(c => P.charGroups.includes(c.group)).map(c => ({ g: P.charScript === 'kata' ? c.kata : c.hira, sub: c.romaji }));
    };
    const sync = () => {
      P.charScript = form.s.value; P.charGroups = [...form.querySelectorAll('[name=g]:checked')].map(i => i.value); P.charShuffle = form.mix.checked; save('hanasu.learn.v1', P);
      form.querySelector('[data-groups]').hidden = P.charScript === 'kanji';
      const c = items().length, go = form.querySelector('.primary'); go.textContent = c ? `Start, ${c} characters` : 'Pick a group'; go.disabled = !c;
    };
    form.onchange = sync; sync();
    form.onsubmit = ev => { ev.preventDefault(); const list = items(); state.chars = { list: P.charShuffle ? shuffle(list) : list, i: 0 }; charCard(); };
    body.append(form);
  } else {
    body.append(el('<p class="muted">Short lessons on how Japanese is put together. Read one, say the examples out loud, then try the prompts at the end.</p>'));
    const list = el('<div class="modes"></div>');
    LESSONS.forEach((L, i) => { const b = el(`<button class="mode" type="button"><strong>${i + 1}. ${esc(L.title)}</strong><span>${esc(L.summary)}</span></button>`); b.onclick = () => showLesson(i); list.append(b); });
    body.append(list);
  }
  render(n, 'learn');
}
function flashCard() {
  const f = state.flash, card = f.cards[f.i], n = tpl('t-flash'), q = s => n.querySelector(s);
  q('[data-bar]').style.width = Math.round(100 * (f.i + 1) / f.cards.length) + '%';
  q('[data-counter]').textContent = `${f.i + 1} of ${f.cards.length}`;
  q('[data-deck-name]').textContent = (state.decks.find(d => d.id === card.deckId) || {}).name || '';
  q('[data-en]').textContent = card.en; q('[data-ja]').textContent = card.ja; q('[data-romaji]').textContent = fmtRomaji(card.romaji);
  q('[data-notes]').textContent = card.notes || '';
  q('[data-tip]').hidden = !card.tip; q('[data-tip-text]').textContent = card.tip || '';
  renderMorae(q('[data-morae]'), card);
  q('[data-examples]').innerHTML = (card.examples || []).map(ex => `<div class="example"><div class="ja">${esc(ex.ja)}</div><div class="romaji">${esc(fmtRomaji(ex.romaji))}</div><div class="en">${esc(ex.en)}</div></div>`).join('');
  q('[data-audio]').append(audioButtons(card.ja, splitMorae((card.kana || romajiToKana(card.romaji)).replace(/ /g, '')).length > 1 ? card : null));
  const go = d => { const j = f.i + d; if (j < 0) return; if (j >= f.cards.length) return showLearn('cards'); f.i = j; flashCard(); };
  const prev = q('[data-prev]'), next = q('[data-next]');
  prev.disabled = f.i === 0; prev.onclick = () => go(-1);
  next.textContent = f.i === f.cards.length - 1 ? 'Done' : 'Next'; next.onclick = () => go(1);
  q('[data-done]').onclick = () => showLearn('cards');
  n.tabIndex = -1; n.onkeydown = ev => { if (ev.key === 'ArrowRight') go(1); else if (ev.key === 'ArrowLeft') go(-1); };
  render(n, 'learn'); next.focus({ preventScroll: true });
  if (state.settings.autoplay) speak(card.ja);
}
// Character study: the glyph on the left, a pad on the right to trace or write it. Ink is never saved or scored.
// Stroke paths come from strokes.js (109 x 109 box per glyph). A two-kana combination sits side by side.
function strokeSvg(text, cls) {
  const glyphs = [...text]; if (!glyphs.every(g => STROKES[g])) return null;
  const w = 109 * glyphs.length, pad = (w - 109) / 2; let n = 0;
  const body = glyphs.map((g, gi) => `<g transform="translate(${gi * 109} 0)">${STROKES[g].map(([d, x, y]) => `<path d="${d}"/><text x="${x}" y="${y}">${++n}</text>`).join('')}</g>`).join('');
  return el(`<svg class="${cls}" viewBox="0 ${-pad} ${w} ${w}" aria-hidden="true">${body}</svg>`);
}
// Stroke comparison, all in canvas pixels. W is the pad width; every tolerance scales with it.
const STROKE_N = 24;
function strokeLength(pts) { let t = 0; for (let i = 1; i < pts.length; i++) t += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return t; }
function resampleStroke(pts) { // STROKE_N points evenly spaced along the stroke
  const d = [0]; for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = d[d.length - 1], out = []; if (!total) return Array.from({ length: STROKE_N }, () => pts[0]);
  for (let i = 0, j = 1; i < STROKE_N; i++) {
    const t = total * i / (STROKE_N - 1); while (j < pts.length - 1 && d[j] < t) j++;
    const a = pts[j - 1], b = pts[j], f = (t - d[j - 1]) / ((d[j] - d[j - 1]) || 1); out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}
const STROKE_TOL = { start: 0.2, end: 0.22, shape: 0.13, short: 0.4, long: 2.5 }; // fractions of W, and length ratios
// Returns how far off the stroke is on average (a fraction of W, lower is closer), or Infinity when it does not fit at all.
function strokeFit(u, ulen, e, W) {
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), T = STROKE_TOL, last = STROKE_N - 1, no = Infinity;
  if (dist(u[0], e.pts[0]) > T.start * W || dist(u[last], e.pts[last]) > T.end * W) return no;
  const off = u.reduce((s, p, i) => s + dist(p, e.pts[i]), 0) / STROKE_N / W;
  if (off > T.shape) return no;
  if (e.len > 0.15 * W && (ulen < T.short * e.len || ulen > T.long * e.len)) return no;
  const ec = [e.pts[last][0] - e.pts[0][0], e.pts[last][1] - e.pts[0][1]], uc = [u[last][0] - u[0][0], u[last][1] - u[0][1]], el2 = Math.hypot(...ec), ul = Math.hypot(...uc);
  if (el2 > 0.05 * W && (ul < 0.02 * W || (ec[0] * uc[0] + ec[1] * uc[1]) / (el2 * ul) < 0.2)) return no; // must run the same way; a dot may go either way
  return off;
}
function charCard() {
  const s = state.chars, it = s.list[s.i];
  const count = [...it.g].every(g => STROKES[g]) ? [...it.g].reduce((t, g) => t + STROKES[g].length, 0) : 0;
  const n = el(`<section class="panel study">
    <div class="progressbar"><div style="width:${Math.round(100 * (s.i + 1) / s.list.length)}%"></div></div>
    <div class="study-meta"><span>${s.i + 1} of ${s.list.length}</span><span>Characters</span></div>
    <div class="card trace">
      <div class="trace-info"><div class="trace-glyph">${esc(it.g)}</div><div class="trace-sub">${esc(it.sub)}</div>${it.more ? `<div class="muted small">${esc(fmtRomaji(it.more))}</div>` : ''}${count ? `<div class="muted small">${count} stroke${count > 1 ? 's' : ''}</div>` : ''}<div data-audio></div></div>
      <div class="trace-pad"><div class="trace-guide" aria-hidden="true">${esc(it.g)}</div><canvas aria-label="Writing box for ${esc(it.g)}"></canvas></div>
      <div class="trace-status small" data-status aria-live="polite"></div>
      <div class="row trace-tools"><button type="button" data-clear>Clear</button><button type="button" data-order ${count ? '' : 'hidden'}>▶ Stroke order</button><span class="trace-toggles"><label class="field check" ${count ? '' : 'hidden'}><input type="checkbox" data-check ${learnPrefs.check === false ? '' : 'checked'}><span>Check</span></label><label class="field check"><input type="checkbox" data-guide ${learnPrefs.guide === false ? '' : 'checked'}><span>Guide</span></label></span></div>
      <div class="pager"><button type="button" data-prev>← Back</button><button type="button" class="primary" data-next></button></div>
    </div>
    <button class="link" data-done>Back to Study</button></section>`);
  const q = x => n.querySelector(x), pad = q('.trace-pad'), cv = q('canvas'), ctx = cv.getContext('2d');
  let guide = q('.trace-guide');
  const svg = strokeSvg(it.g, 'trace-guide strokes'); if (svg) { guide.replaceWith(svg); guide = svg; }
  q('[data-audio]').append(audioButtons(it.g));
  const size = () => {
    const w = pad.clientWidth, dpr = window.devicePixelRatio || 1; if (!w) return;
    cv.width = cv.height = Math.round(w * dpr);
    if (!svg) guide.style.fontSize = Math.round(w * (it.g.length > 1 ? 0.44 : 0.74)) + 'px';
    Object.assign(ctx, { lineWidth: Math.max(3, w / 26) * dpr, lineCap: 'round', lineJoin: 'round', strokeStyle: getComputedStyle(pad).color });
  };
  const at = ev => { const r = cv.getBoundingClientRect(), k = cv.width / r.width; return [(ev.clientX - r.left) * k, (ev.clientY - r.top) * k]; };
  // Ink: every stroke kept on the pad is in `ink`, so a rejected stroke can be wiped by redrawing the rest.
  let cur = null; const ink = [];
  const dot = p => { ctx.beginPath(); ctx.arc(p[0], p[1], ctx.lineWidth / 2, 0, 7); ctx.fillStyle = ctx.strokeStyle; ctx.fill(); };
  const seg = (a, b) => { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); };
  const redraw = () => { ctx.clearRect(0, 0, cv.width, cv.height); ink.forEach(st => { dot(st[0]); for (let i = 1; i < st.length; i++) seg(st[i - 1], st[i]); }); };
  cv.onpointerdown = ev => { ev.preventDefault(); cv.setPointerCapture(ev.pointerId); cur = [at(ev)]; dot(cur[0]); };
  cv.onpointermove = ev => { if (!cur) return; const p = at(ev); seg(cur[cur.length - 1], p); cur.push(p); };
  cv.onpointerup = cv.onpointercancel = () => { if (!cur) return; const st = cur; cur = null; ink.push(st); judge(st); };

  // Stroke check: feedback only, nothing is scored or saved. Each stroke is compared with the next expected one
  // for where it starts and ends, which way it runs, and its rough shape. A miss is wiped so it can be tried again.
  const guidePaths = svg ? [...svg.querySelectorAll('path')] : [], status = q('[data-status]'), cbox = q('[data-check]');
  let k = 0, misses = 0;
  const expected = i => {
    if (!expected.cache) expected.cache = [];
    if (expected.cache[i]) return expected.cache[i];
    const p = guidePaths[i], vb = svg.viewBox.baseVal, sc = cv.width / vb.width, dx = p.parentNode.transform.baseVal.consolidate().matrix.e, len = p.getTotalLength();
    const pts = Array.from({ length: STROKE_N }, (_, t) => { const pt = p.getPointAtLength(len * t / (STROKE_N - 1)); return [(pt.x + dx - vb.x) * sc, (pt.y - vb.y) * sc]; });
    return expected.cache[i] = { pts, len: len * sc };
  };
  const say = (text, cls) => { status.textContent = text; status.className = 'trace-status small ' + (cls || ''); };
  const prompt = () => { if (!count || !cbox.checked) return say(''); k >= count ? say(`All ${count} stroke${count > 1 ? 's' : ''}, in order.`, 'ok') : say(`Stroke ${k + 1} of ${count}.`); };
  function judge(st) {
    if (!count || !cbox.checked || k >= count) return; // free drawing
    const u = resampleStroke(st), ulen = strokeLength(st), W = cv.width, e = expected(k);
    // It must fit the expected stroke, and no later stroke may fit it clearly better (two parallel lines sit close together).
    const fit = strokeFit(u, ulen, e, W), later = [...Array(count).keys()].filter(i => i > k).map(i => [strokeFit(u, ulen, expected(i), W), i]).sort((a, b) => a[0] - b[0])[0];
    const other = later && later[0] < Infinity && later[0] < fit * 0.6 ? later[1] : undefined;
    if (fit < Infinity && other === undefined) {
      guidePaths[k].classList.add('done'); k++; misses = 0; return prompt();
    }
    ink.pop(); redraw(); misses++;
    if (other === undefined && strokeFit(u, ulen, { pts: [...e.pts].reverse(), len: e.len }, W) < Infinity) say(`Right stroke, wrong direction. Start stroke ${k + 1} from the other end.`, 'miss');
    else if (other !== undefined) say(`That is stroke ${other + 1}. Stroke ${k + 1} comes first.`, 'miss');
    else say(`Not quite. Try stroke ${k + 1} again.`, 'miss');
    if (misses >= 2) play([k], 500);
  }
  const resetCheck = () => { k = 0; misses = 0; guidePaths.forEach(p => p.classList.remove('done')); prompt(); };

  // Stroke order: draw strokes in turn over the guide, then clear the demonstration. `only` limits it to a hint for some strokes.
  let run = 0;
  const stopOrder = () => { run++; pad.querySelectorAll('.trace-demo').forEach(x => x.remove()); };
  const play = async (only, linger = 1400) => {
    stopOrder(); const mine = run, demo = strokeSvg(it.g, 'trace-demo'); pad.insertBefore(demo, cv);
    const all = [...demo.querySelectorAll('path')], still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    all.forEach(p => { const len = p.getTotalLength(); p.style.strokeDasharray = len; p.style.strokeDashoffset = len; });
    const paths = only ? only.map(i => all[i]) : all;
    for (const p of paths) {
      if (mine !== run) return;
      const len = p.getTotalLength(); p.nextElementSibling.style.opacity = 1;
      if (still) p.style.strokeDashoffset = 0;
      else { await p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 220 + len * 9, easing: 'ease-in-out' }).finished.catch(() => {}); p.style.strokeDashoffset = 0; }
      await wait(still ? 500 : 180);
    }
    await wait(linger); if (mine === run) stopOrder();
  };
  q('[data-order]').onclick = () => play();
  q('[data-clear]').onclick = () => { stopOrder(); ink.length = 0; redraw(); resetCheck(); };
  // The guide is hidden with visibility, not display, so its paths can still be measured for the check.
  const gbox = q('[data-guide]'); guide.classList.toggle('off', !gbox.checked);
  gbox.onchange = () => { learnPrefs.guide = gbox.checked; save('hanasu.learn.v1', learnPrefs); guide.classList.toggle('off', !gbox.checked); };
  cbox.onchange = () => { learnPrefs.check = cbox.checked; save('hanasu.learn.v1', learnPrefs); prompt(); };
  const go = d => { const j = s.i + d; if (j < 0) return; stopOrder(); if (j >= s.list.length) return showLearn('chars'); s.i = j; charCard(); };
  const prev = q('[data-prev]'), next = q('[data-next]');
  prev.disabled = s.i === 0; prev.onclick = () => go(-1);
  next.textContent = s.i === s.list.length - 1 ? 'Done' : 'Next'; next.onclick = () => go(1);
  q('[data-done]').onclick = () => { stopOrder(); showLearn('chars'); };
  render(n, 'learn'); size(); prompt();
}
// Lesson text marks romaji as {romaji} so the macron setting applies, and **bold** for the part a line is about.
function rich(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\{(.+?)\}/g, (m, r) => `<span class="rj">${fmtRomaji(r)}</span>`); }
function lessonBlock(b) {
  if (b.h) return el(`<h2>${rich(b.h)}</h2>`);
  if (b.p) return el(`<p>${rich(b.p)}</p>`);
  if (b.frame) return el(`<div class="frame">${rich(b.frame)}${b.gloss ? `<small>${rich(b.gloss)}</small>` : ''}</div>`);
  if (b.table) return el(`<div class="table-wrap"><table class="lesson-table">${b.head ? `<tr>${b.head.map(c => `<th>${rich(c)}</th>`).join('')}</tr>` : ''}${b.table.map(r => `<tr>${r.map(c => `<td>${rich(c)}</td>`).join('')}</tr>`).join('')}</table></div>`);
  if (b.ex) return el(`<div class="lesson-ex">${b.ex.map(([ja, r, en, note]) => `<div class="example"><div class="ja">${esc(ja)}</div><div class="romaji">${rich('{' + r + '}')}</div><div class="en">${rich(en)}</div>${note ? `<div class="note">${rich(note)}</div>` : ''}</div>`).join('')}</div>`);
  if (b.trap) return el(`<div class="tip"><span class="tip-label">English habit to drop</span>${rich(b.trap)}</div>`);
  if (b.say) return el(`<div class="lesson-say">${b.say.map(([en, ja, r]) => `<details class="explainer"><summary>${rich(en)}</summary><div class="explainer-body"><div class="ja">${esc(ja)}</div><div class="romaji">${rich('{' + r + '}')}</div></div></details>`).join('')}</div>`);
  return el('<div></div>');
}
function showLesson(i) {
  const L = LESSONS[i];
  const n = el(`<section class="panel lesson"><div class="study-meta"><span>Lesson ${i + 1} of ${LESSONS.length}</span><span>Study</span></div><h1>${esc(L.title)}</h1><p class="muted">${esc(L.summary)}</p><div data-body></div><div class="pager"><button type="button" data-prev>← Back</button><button type="button" class="primary" data-next></button></div><button class="link" data-all>All lessons</button></section>`);
  n.querySelector('[data-body]').append(...L.blocks.map(lessonBlock));
  const prev = n.querySelector('[data-prev]'), next = n.querySelector('[data-next]');
  prev.disabled = i === 0; prev.onclick = () => showLesson(i - 1);
  next.textContent = i === LESSONS.length - 1 ? 'Done' : 'Next: ' + LESSONS[i + 1].title; next.onclick = () => i === LESSONS.length - 1 ? showLearn('lessons') : showLesson(i + 1);
  n.querySelector('[data-all]').onclick = () => showLearn('lessons');
  render(n, 'learn');
}

/* ---------- browse ---------- */
function showBrowse() {
  const n = tpl('t-browse'), wrap = n.querySelector('[data-browse]');
  state.decks.forEach(d => {
    const rows = d.cards.map(c => { const p = viewProg('c', c.id);
      const seen = !p ? '–' : `${p.correct}/${p.seen}`;
      return `<tr><td class="ja">${esc(c.ja)}<span class="lvl">L${cardLevel(c)}</span></td><td class="r">${esc(fmtRomaji(c.romaji))}</td><td>${esc(c.en)}</td><td class="due">${seen}${p && p.overconf ? ' · ' + p.overconf + '×sure-wrong' : ''}</td></tr>`; }).join('');
    wrap.append(el(`<div class="browse-deck"><h2>${esc(d.name)} <span class="muted small">${esc(d.file)}</span></h2><p class="muted small">${esc(d.description || '')}</p><table>${rows}</table></div>`));
  });
  render(n, 'browse');
}

/* ---------- settings ---------- */
function showSettings() {
  const n = tpl('t-settings');
  n.querySelectorAll('[data-set]').forEach(i => {
    const k = i.dataset.set;
    if (i.type === 'checkbox') { i.checked = !!state.settings[k]; i.onchange = () => { state.settings[k] = i.checked; saveSettings(); }; }
    else { i.value = state.settings[k]; i.onchange = () => { state.settings[k] = Number(i.value); saveSettings(); }; }
  });
  n.querySelector('[data-export]').onclick = () => {
    const blob = new Blob([JSON.stringify({ progress: state.progress, exported: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'hanasu-progress.json' }); a.click();
  };
  n.querySelector('[data-import]').onchange = async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try { const d = JSON.parse(await f.text()); if (d.progress) { state.progress = d.progress; saveProgress(); showSettings(); } } catch { alert('Not a valid progress file.'); }
  };
  n.querySelector('[data-reset]').onclick = () => { if (confirm('Erase all progress on this device?')) { state.progress = {}; saveProgress(); showSettings(); } };
  // sync between devices
  const out = n.querySelector('[data-sync-out]'), info = n.querySelector('[data-sync-info]');
  n.querySelector('[data-sync-devices]').textContent = syncedDeviceCount() ? `This device plus ${syncedDeviceCount()} other${syncedDeviceCount() > 1 ? 's' : ''} merged so far.` : 'No other devices merged yet.';
  n.querySelector('[data-sync-make]').onclick = async () => {
    const code = await encodeSync();
    const link = `${location.origin}${location.pathname}#sync=${code}`;
    out.hidden = false; n.querySelector('[data-sync-link]').value = link;
    const qr = n.querySelector('[data-qr]'); qr.replaceChildren();
    const fits = link.length <= 2900;
    info.textContent = `${Math.round(link.length / 1024 * 10) / 10} KB. ${fits ? 'Scan with the other device\'s camera, or copy and open the link there.' : 'Too much progress for a QR code; copy or share the link instead.'}`;
    if (fits) {
      try { await loadQr(); new QRCode(qr, { text: link, width: 256, height: 256, correctLevel: QRCode.CorrectLevel.L }); }
      catch (e) { info.textContent += ' QR unavailable offline; use the link.'; }
    }
    n.querySelector('[data-sync-copy]').onclick = async () => { try { await navigator.clipboard.writeText(link); info.textContent = 'Link copied.'; } catch { n.querySelector('[data-sync-link]').select(); } };
    const sh = n.querySelector('[data-sync-share]'); sh.hidden = !navigator.share;
    sh.onclick = () => navigator.share({ title: 'Hanasu Cards sync', url: link }).catch(() => {});
  };
  // voice picker: rendered voices from audio/index.json, plus the device's own voice
  const vsel = n.querySelector('[data-voice]'), vstat = n.querySelector('[data-voice-status]');
  const deviceName = 'speechSynthesis' in window ? (jaVoice ? jaVoice.name : 'none found') : 'not supported';
  vsel.replaceChildren(...(audioIndex ? audioIndex.voices : []).map(v => el(`<option value="${esc(v.id)}">${esc(v.name)}</option>`)), el(`<option value="device">This device's voice (${esc(deviceName)})</option>`));
  vsel.value = renderedVoice() || 'device';
  const voiceStatus = () => {
    if (!renderedVoice()) { vstat.textContent = jaVoice || !('speechSynthesis' in window) ? '' : 'No Japanese voice found on this device. Audio will be silent.'; return; }
    precacheVoice((done, total, failed, finished) => {
      vstat.textContent = !finished ? `Saving this voice for offline use: ${done} of ${total} clips.`
        : failed ? `${done} of ${total} clips saved for offline use. The rest will be fetched when played.` : 'Saved for offline use.';
    });
  };
  vsel.onchange = () => { state.settings.voice = vsel.value; saveSettings(); precacheRun++; voiceStatus(); speak('こんにちは'); };
  voiceStatus();
  n.querySelector('[data-voice-info]').textContent = audioIndex ? 'Voice credits: ' + audioIndex.voices.map(v => v.credit).join(', ') + '. Anything without a recorded clip is read by this device\'s voice.' : '';
  n.querySelector('[data-stroke-info]').innerHTML = 'Stroke order data: <a href="https://kanjivg.tagaini.net" rel="noopener">KanjiVG</a>, © Ulrich Apel, used under <a href="https://creativecommons.org/licenses/by-sa/3.0/" rel="noopener">CC BY-SA 3.0</a>.';
  render(n, 'settings');
}

let qrPromise = null;
function loadQr() {
  if (window.QRCode) return Promise.resolve();
  return qrPromise || (qrPromise = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js'; sc.onload = res; sc.onerror = () => { qrPromise = null; rej(new Error('qr')); }; document.head.append(sc); }));
}
async function handleSyncHash() {
  const m = location.hash.match(/^#sync=(.+)$/); if (!m) return false;
  history.replaceState(null, '', location.pathname);
  const n = tpl('t-synced');
  try {
    const r = applySync(await decodeSync(m[1]));
    n.querySelector('[data-summary]').innerHTML = statBox(r.devices, 'devices merged') + statBox(r.cards, 'card records') + statBox(r.kana, 'kana records') + statBox(r.kanji, 'kanji records');
    n.querySelector('[data-synced-msg]').textContent = 'Counts from the other device are added to yours. Syncing the same link twice changes nothing.';
  } catch (e) { n.querySelector('[data-synced-msg]').textContent = 'Could not read that sync link: ' + e.message; }
  render(n, 'settings'); return true;
}
window.addEventListener('hashchange', () => { if (state.decks.length) handleSyncHash(); });
Promise.all([loadDecks(), loadAudioIndex()]).then(async () => { if (!(await handleSyncHash())) showLearn(); setTimeout(() => precacheVoice().catch(() => {}), 4000); }).catch(err => { view.innerHTML = `<p>Could not load decks: ${esc(err.message)}. Serve this folder over http (e.g. <code>python3 -m http.server</code>); file:// blocks fetch.</p>`; });
