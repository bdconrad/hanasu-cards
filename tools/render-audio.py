#!/usr/bin/env python3
"""Render the pre-recorded voice clips in audio/.

Needs the speech engine running on localhost:50021 and ffmpeg on the PATH. See README.md, "Voices".

    python3 tools/render-audio.py --check    # compare the engine's reading of every card with its romaji
    python3 tools/render-audio.py            # render what is missing or changed, prune what is no longer used
    python3 tools/render-audio.py --force    # render everything again

Every text the app can play gets two clips per voice: <key>.mp3 (normal) and <key>.c.mp3 (slow, with
longer consonants). audio/index.json maps text to key. Texts are: each card's `ja`, each kana on the
charts, and each mora unit the reveal strip and Syllables can ask for.
"""
import io, json, os, re, subprocess, sys, urllib.parse, urllib.request, wave
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = 'http://127.0.0.1:50021'
VERSION = 1  # bump with AUDIO_CACHE in app.js when existing clips are re-rendered
SLOW_SPEED, CONSONANT_STRETCH = 0.7, 1.7

# id (folder name), engine style id, name shown in the picker, credit line the voice's terms require
VOICES = [
    ('metan', 2, 'Metan', 'VOICEVOX:四国めたん'),
    ('no7', 30, 'No.7', 'VOICEVOX:No.7'),
    ('ryusei', 13, 'Ryusei', 'VOICEVOX:青山龍星'),
    ('takehiro', 11, 'Takehiro', 'VOICEVOX:玄野武宏'),
]

# Cards the engine misreads from `ja`: card id -> text to send instead (usually the kana).
READ_AS = {
    're-06': 'おすすめはなんですか', 'sh-12': 'これはなんですか', 'he-12': 'お名前はなんですか', 'he-13': 'お仕事はなんですか',
    'he-19': 'これはなんと言いますか', 'sh-04': '袋は要りません', 'sh-07': 'レシートは要りません', 'he-09': 'にほんは初めてです',
}


# ---------- the app's romaji -> kana rules, ported from app.js (romajiTokens, moraePairs, splitMorae) ----------
def kana_table():
    src = open(os.path.join(ROOT, 'app.js'), encoding='utf-8').read()
    block = re.search(r'const KANA = \{(.*?)\n\};', src, re.S).group(1)
    return dict(re.findall(r"(\w+):'([^']+)'", block))


KANA = kana_table()
KANA_ROWS = json.loads(re.sub(r'(\w+):', r'"\1":', re.search(r'const KANA_ROWS = (\{.*?\n\});', open(os.path.join(ROOT, 'kana.js'), encoding='utf-8').read(), re.S).group(1).replace("'", '"').replace('null', 'null')).replace(',\n}', '\n}'))


def to_macron(r):
    return re.sub('ee', 'ē', re.sub('aa', 'ā', re.sub('uu', 'ū', re.sub('ou|oo', 'ō', r))))


def romaji_tokens(r):
    s = (r or '').lower()
    for a, b in (('ā', 'aa'), ('ī', 'ii'), ('ū', 'uu'), ('ē', 'ee'), ('ō', 'ou')):
        s = s.replace(a, b)
    s = re.sub(r"[^a-z' ]", '', s)
    out, i = [], 0
    while i < len(s):
        c, nxt = s[i], s[i + 1:i + 2]
        if c == ' ':
            out.append([' ', ' ']); i += 1; continue
        if c == "'":
            i += 1; continue
        if c == 'n' and not re.match('[aiueoy]', nxt):
            out.append(['n', 'ん']); i += 1; continue
        if c in 'kstpcgzjdbfrhm' and (nxt == c or (c == 't' and s[i:i + 3] == 'tch')):
            out.append([c, 'っ']); i += 1; continue
        for n in (3, 2, 1):
            k = s[i:i + n]
            if k in KANA:
                out.append([k, KANA[k]]); i += n; break
        else:
            out.append([c, c]); i += 1
    return out


def romaji_to_kana(r):
    return ''.join(k for _, k in romaji_tokens(r))


def morae_pairs(r, macron):
    out = []
    for tr, tk in romaji_tokens(r):
        prev = out[-1] if out else None
        if prev and prev[1].endswith('っ') and tk != ' ':
            prev[0] += tr; prev[1] += tk; continue
        if macron and prev and re.fullmatch('[aeiou]', tr) and prev[1] != ' ' and (
                (prev[0].endswith('o') and tr in 'ou') or (prev[0].endswith(tr) and tr != 'i')):
            prev[0] = to_macron(prev[0] + tr); prev[1] += tk; continue
        out.append([tr, tk])
    return out


def split_morae(kana):
    out = []
    for ch in kana:
        if ch in 'ゃゅょぁぃぅぇぉャュョァィゥェォー' and out:
            out[-1] += ch
        elif out and out[-1][-1] in 'っッ':
            out[-1] += ch
        else:
            out.append(ch)
    return out


def to_hira(s):
    return ''.join(chr(ord(c) - 0x60) if 'ァ' <= c <= 'ヶ' else c for c in s)


# ---------- what to render ----------
def load_cards():
    cards = []
    for f in json.load(open(os.path.join(ROOT, 'decks/index.json'), encoding='utf-8')):
        cards += json.load(open(os.path.join(ROOT, 'decks', f), encoding='utf-8'))['cards']
    return cards


def clip_list(cards):
    """text -> (key, text sent to the engine). Card texts first, so a kana-only card keeps its card key."""
    clips = {}
    for c in cards:
        clips.setdefault(c['ja'], (c['id'], READ_AS.get(c['id'], c['ja'])))
    units = set()
    for rows in KANA_ROWS.values():
        units.update(KANA[k] if k != 'n' else 'ん' for r in rows for k in r if k)
    for c in cards:
        source = c.get('kana') or c['romaji']
        for w in (c.get('kana') or romaji_to_kana(c['romaji'])).split(' '):
            units.update(split_morae(w))
        for macron in (False, True):
            units.update(k for _, k in morae_pairs(source, macron) if k != ' ')
    for u in sorted(to_hira(x) for x in units if x):
        if re.fullmatch('[ぁ-ゖー]+', u):
            clips.setdefault(u, ('k-' + ''.join('%x' % ord(ch) for ch in u), u))
    return clips


# ---------- engine ----------
def post(path, params, body=None):
    req = urllib.request.Request(f'{API}{path}?{urllib.parse.urlencode(params)}', data=json.dumps(body).encode() if body is not None else b'',
                                 method='POST', headers={'Content-Type': 'application/json'})
    return urllib.request.urlopen(req).read()


def query(text, style):
    return json.loads(post('/audio_query', {'text': text, 'speaker': style}))


def render(text, style, path, clear):
    q = query(text, style)
    if clear:
        q['speedScale'] = SLOW_SPEED
        for phrase in q['accent_phrases']:
            for m in phrase['moras']:
                if m.get('consonant_length'):
                    m['consonant_length'] *= CONSONANT_STRETCH
    wav = post('/synthesis', {'speaker': style}, q)
    with wave.open(io.BytesIO(wav)) as w:
        assert w.getnframes() > 0, text
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-b:a', '48k', path], input=wav, check=True)


# ---------- reading check ----------
INV = {}
for _r, _k in KANA.items():
    if not _r.endswith('_'):
        INV.setdefault(_k, _r)
INV.update({'ん': 'n', 'を': 'o', 'ぢ': 'ji', 'づ': 'zu'})


def kana_to_romaji(kana):
    kana, out, i, double = to_hira(kana), '', 0, False
    while i < len(kana):
        if kana[i] == 'っ':
            double = True; i += 1; continue
        if kana[i] == 'ー':
            out += out[-1:]; i += 1; continue
        for n in (2, 1):
            if kana[i:i + n] in INV:
                r = INV[kana[i:i + n]]
                out += (r[0] if double else '') + r; double = False; i += n; break
        else:
            out += '?'; i += 1
    return out


def sound(r):
    r = re.sub('[^a-z?]', '', r.lower())
    for a, b in (('tch', 'cch'), ('wo', 'o'), ('ou', 'oo'), ('ei', 'ee'), ('di', 'ji'), ('du', 'zu'), ('si', 'shi'), ('tu', 'tsu'), ('hu', 'fu'), ('m(?=[bp])', 'n')):
        r = re.sub(a, b, r)
    return r


def check(cards):
    bad = 0
    for c in cards:
        text = READ_AS.get(c['id'], c['ja'])
        got = re.sub(r"[^ァ-ヶー]", '', query(text, VOICES[0][1])['kana'])
        if sound(kana_to_romaji(got)) != sound(c['romaji']):
            bad += 1
            print(f"{c['id']}  {c['ja']}  romaji: {c['romaji']}  engine: {got} ({kana_to_romaji(got)})")
    print(f'{len(cards)} cards checked, {bad} read differently from their romaji')
    return bad


def main():
    cards = load_cards()
    if '--check' in sys.argv:
        sys.exit(1 if check(cards) else 0)
    force = '--force' in sys.argv
    clips = clip_list(cards)
    index_path = os.path.join(ROOT, 'audio/index.json')
    old = {}
    if os.path.exists(index_path):
        old = {k: t for t, k in json.load(open(index_path, encoding='utf-8')).get('sent', {}).items()}
    jobs, keep = [], set()
    for vid, style, _, _ in VOICES:
        os.makedirs(os.path.join(ROOT, 'audio', vid), exist_ok=True)
        for text, (key, send) in clips.items():
            for clear in (False, True):
                name = f'{key}.c.mp3' if clear else f'{key}.mp3'
                path = os.path.join(ROOT, 'audio', vid, name)
                keep.add(path)
                if force or not os.path.exists(path) or old.get(key) != send:
                    jobs.append((send, style, path, clear))
    print(f'{len(clips)} texts, {len(VOICES)} voices, {len(jobs)} clips to render')
    done = 0
    with ThreadPoolExecutor(4) as pool:
        for _ in pool.map(lambda j: render(*j), jobs):
            done += 1
            if done % 200 == 0:
                print(f'  {done} of {len(jobs)}', flush=True)
    pruned = 0
    for vid, *_ in VOICES:
        d = os.path.join(ROOT, 'audio', vid)
        for f in os.listdir(d):
            if os.path.join(d, f) not in keep:
                os.remove(os.path.join(d, f)); pruned += 1
    json.dump({
        'v': VERSION,
        'voices': [{'id': v, 'name': n, 'credit': c} for v, _, n, c in VOICES],
        'clips': {t: k for t, (k, _) in clips.items()},
        # what was sent to the engine for each key, so a changed card re-renders
        'sent': {s: k for _, (k, s) in clips.items()},
    }, open(index_path, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    size = sum(os.path.getsize(p) for p in keep)
    print(f'rendered {len(jobs)}, pruned {pruned}, {len(keep)} files, {size / 1e6:.1f} MB')


if __name__ == '__main__':
    main()
