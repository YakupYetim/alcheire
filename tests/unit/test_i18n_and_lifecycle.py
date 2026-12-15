"""
Tests for TR/EN/DE i18n integrity, scrub marker tooltip/snap contracts,
local folder picker & server lifecycle endpoints, and ASCII filename cleanliness.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if PROJECT_ROOT not in sys.path:
    sys.path.insert(0, PROJECT_ROOT)

import server
from backend import config as cfg


def _read_text(rel_path: str) -> str:
    with open(os.path.join(PROJECT_ROOT, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


class TestI18nIntegrityAndBehavior(unittest.TestCase):
    def test_i18n_dictionaries_have_identical_keysets_and_cover_index_html(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node runtime unavailable")

        i18n_path = os.path.join(PROJECT_ROOT, "static", "js", "i18n.js")
        index_html = _read_text("index.html")
        used_keys = sorted(set(
            re.findall(r'data-i18n(?:-placeholder|-title|-aria-label)?="([^"]+)"', index_html)
        ))

        script = r"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync(process.argv[1], 'utf8');
const ctx = { console, window: {}, navigator: { language: 'en-US' }, localStorage: { getItem: () => null, setItem: () => {} } };
vm.createContext(ctx);
vm.runInContext(code + '\nthis.__EXPORT = { I18N_DICT, detectInitialLanguage, t, setLanguage };', ctx);
const dict = ctx.__EXPORT.I18N_DICT;

// Parse raw I18N_PHRASES object literal keys from source to detect duplicate keys
const phrasesIdx = code.indexOf('const I18N_PHRASES = {');
let pIdx = code.indexOf('{', phrasesIdx) + 1;
let pDepth = 1;
let expectKey = true;
const rawPhraseKeys = [];
while (pIdx < code.length && pDepth > 0) {
  const ch = code[pIdx];
  const nxt = code[pIdx + 1];
  if (ch === '/' && nxt === '/') { while (pIdx < code.length && code[pIdx] !== '\n') pIdx++; continue; }
  if (ch === '/' && nxt === '*') { pIdx += 2; while (pIdx < code.length && !(code[pIdx] === '*' && code[pIdx + 1] === '/')) pIdx++; pIdx += 2; continue; }
  if (ch === '{' || ch === '[') { pDepth++; pIdx++; continue; }
  if (ch === '}' || ch === ']') { pDepth--; pIdx++; continue; }
  if (ch === ',' && pDepth === 1) { expectKey = true; pIdx++; continue; }
  if ((ch === "'" || ch === '"') && pDepth === 1 && expectKey) {
    const q = ch; pIdx++; let s = '';
    while (pIdx < code.length && code[pIdx] !== q) {
      if (code[pIdx] === '\\') { s += code[pIdx + 1]; pIdx += 2; continue; }
      s += code[pIdx++];
    }
    pIdx++;
    rawPhraseKeys.push(s);
    expectKey = false;
    continue;
  }
  if (ch === "'" || ch === '"' || ch === '`') {
    const q = ch; pIdx++;
    while (pIdx < code.length && code[pIdx] !== q) {
      if (code[pIdx] === '\\') { pIdx += 2; continue; }
      pIdx++;
    }
    pIdx++;
    continue;
  }
  pIdx++;
}
const seenPhrases = new Set();
const dupPhrases = [];
for (const k of rawPhraseKeys) {
  if (seenPhrases.has(k)) dupPhrases.push(k);
  seenPhrases.add(k);
}

console.log(JSON.stringify({
  tr: Object.keys(dict.tr).sort(),
  en: Object.keys(dict.en).sort(),
  de: Object.keys(dict.de).sort(),
  emptyTr: Object.entries(dict.tr).filter(([,v]) => !String(v || '').trim()).map(([k]) => k),
  emptyEn: Object.entries(dict.en).filter(([,v]) => !String(v || '').trim()).map(([k]) => k),
  emptyDe: Object.entries(dict.de).filter(([,v]) => !String(v || '').trim()).map(([k]) => k),
  phraseCount: rawPhraseKeys.length,
  dupPhrases,
}));
"""
        proc = subprocess.run([node, "-e", script, i18n_path], capture_output=True, text=True, check=True)
        info = json.loads(proc.stdout.strip())
        self.assertEqual(info["tr"], info["en"])
        self.assertEqual(info["tr"], info["de"])
        self.assertEqual(info["emptyTr"], [])
        self.assertEqual(info["emptyEn"], [])
        self.assertEqual(info["emptyDe"], [])
        self.assertGreater(info["phraseCount"], 0)
        self.assertEqual(info["dupPhrases"], [], f"Duplicate keys in I18N_PHRASES: {info['dupPhrases']}")

        tr_keys = set(info["tr"])
        missing_in_dict = [k for k in used_keys if k not in tr_keys]
        self.assertEqual(missing_in_dict, [], f"Keys in index.html missing from I18N_DICT: {missing_in_dict}")

    def test_i18n_locale_autodetect_and_interpolation(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node runtime unavailable")

        i18n_path = os.path.join(PROJECT_ROOT, "static", "js", "i18n.js")
        script = r"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync(process.argv[1], 'utf8');
function testLocale(navLang) {
  const ctx = {
    console,
    window: {},
    navigator: { language: navLang },
    localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } }
  };
  vm.createContext(ctx);
  vm.runInContext(code + '\nthis.__OUT = { init: detectInitialLanguage(), setDe: setLanguage("de"), deCount: t("catalog.series_count", { count: 7 }), amp: t("catalog.series_count", { count: "$&" }), dollar: t("catalog.series_count", { count: "$$" }) };', ctx);
  return ctx.__OUT;
}
console.log(JSON.stringify({
  tr: testLocale('tr-TR'),
  de: testLocale('de-AT'),
  fr: testLocale('fr-FR'),
  empty: testLocale(''),
}));
"""
        proc = subprocess.run([node, "-e", script, i18n_path], capture_output=True, text=True, check=True)
        res = json.loads(proc.stdout.strip())
        self.assertEqual(res["tr"]["init"], "tr")
        self.assertEqual(res["de"]["init"], "de")
        self.assertEqual(res["fr"]["init"], "en")
        self.assertEqual(res["empty"]["init"], "en")
        self.assertEqual(res["tr"]["setDe"], "de")
        self.assertEqual(res["tr"]["deCount"], "7 Serien")
        self.assertEqual(res["tr"]["amp"], "$& Serien")
        self.assertEqual(res["tr"]["dollar"], "$$ Serien")

    def test_zero_untranslated_turkish_in_en_and_de_html(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node is not installed")
        from html.parser import HTMLParser

        class _VisibleTextExtractor(HTMLParser):
            def __init__(self):
                super().__init__()
                self._skip = []
                self.texts = []
                self.attrs = []
                self.keys = []

            def handle_starttag(self, tag, attrs):
                attr_map = dict(attrs)
                if tag in ("script", "style", "code", "pre", "textarea") or "data-i18n" in attr_map:
                    self._skip.append(tag)
                if "data-i18n" in attr_map and attr_map["data-i18n"]:
                    self.keys.append(attr_map["data-i18n"])
                for key_attr in ("data-i18n-placeholder", "data-i18n-title", "data-i18n-aria-label"):
                    if attr_map.get(key_attr):
                        self.keys.append(attr_map[key_attr])
                for raw_attr, key_attr in (
                    ("placeholder", "data-i18n-placeholder"),
                    ("title", "data-i18n-title"),
                    ("aria-label", "data-i18n-aria-label"),
                ):
                    if key_attr in attr_map or "data-i18n" in attr_map:
                        continue
                    v = attr_map.get(raw_attr)
                    if v and not v.strip().startswith("{"):
                        self.attrs.append(v.strip())

            def handle_endtag(self, tag):
                if self._skip and self._skip[-1] == tag:
                    self._skip.pop()

            def handle_data(self, data):
                if self._skip:
                    return
                s = " ".join(data.split())
                if s and len(s) >= 2:
                    self.texts.append(s)

        index_html = _read_text("index.html")
        parser = _VisibleTextExtractor()
        parser.feed(index_html)
        i18n_path = os.path.join(PROJECT_ROOT, "static", "js", "i18n.js")
        payload = json.dumps({"texts": parser.texts, "attrs": parser.attrs, "keys": sorted(set(parser.keys))}, ensure_ascii=False)
        script = r"""
const fs = require('fs');
const vm = require('vm');
const i18nCode = fs.readFileSync(process.argv[1], 'utf8');
const data = JSON.parse(fs.readFileSync(0, 'utf8'));
const ctx = {
  console,
  window: { navigator: { language: 'tr-TR' } },
  navigator: { language: 'tr-TR' },
  localStorage: { getItem: () => null, setItem: () => {} },
  document: { documentElement: { lang: 'tr' }, querySelectorAll: () => [], getElementById: () => null, body: null }
};
ctx.window.window = ctx.window;
vm.createContext(ctx);
vm.runInContext(i18nCode, ctx);

const trStrict = /[ğşıçĞŞİÇ]/;
const trAny = /[ğüşöçıİĞÜŞÖÇ]/;
const trWords = /\b(Aksiyon|Bilim Kurgu|Gizem|Psikolojik|Gerilim|Dram|Tarihi|Siberpunk|Daralt|Genişlet|Arama|Ayarlar|Haberler|Oynatıcı|Oynatma|Bilgilendirme|Alternatif|Başyapıtlarım|Hızlı|Doğrudan|Tamamlandı|Arşiv|Bölüm|Seri|Serisi|İzleme|Kütüphane|Klasör|Altyazı|Kapat|Açık|Kapalı|Kaydet|İptal|Vazgeç|Sil|Ekle|Düzenle|Temizle|Sıfırla|Saat|Rekor|Favoriler|Biten|Toplam|Oca|Şub|Nis|Haz|Tem|Ağu|Eyl|Eki|Kas)\b/;
const missedEn = [], missedDe = [];
for (const k of data.keys || []) {
  ctx.setLanguage('en', { skipApply: true });
  const en = ctx.t(k);
  ctx.setLanguage('de', { skipApply: true });
  const de = ctx.t(k);
  if (!en || en === k || trAny.test(en) || trWords.test(en)) missedEn.push({ k, en });
  if (!de || de === k || trStrict.test(de) || trWords.test(de)) missedDe.push({ k, de });
}
for (const s of [...data.texts, ...data.attrs]) {
  const en = ctx.translateUiText(s, 'en');
  const de = ctx.translateUiText(s, 'de');
  if (trAny.test(en) || trWords.test(en)) missedEn.push({ s, en });
  if (trStrict.test(de) || trWords.test(de) || (de === s && trAny.test(s))) missedDe.push({ s, de });
}
console.log(JSON.stringify({ missedEn, missedDe }));
"""
        proc = subprocess.run([node, "-e", script, i18n_path], input=payload, capture_output=True, text=True, encoding="utf-8", check=True)
        out = json.loads(proc.stdout.strip())
        self.assertEqual(out["missedEn"], [], f"Untranslated Turkish strings in EN: {out['missedEn'][:10]}")
        self.assertEqual(out["missedDe"], [], f"Untranslated Turkish strings in DE: {out['missedDe'][:10]}")

    def test_zero_hardcoded_turkish_ui_strings_in_js_modules(self):
        js_dir = os.path.join(PROJECT_ROOT, "static", "js")
        tr_diac = re.compile(r"[çğıöşüÇĞİÖŞÜ]")
        tr_words = re.compile(
            r"\b(Saat|Seri|Serisi|Rekor|Favoriler|Biten|Toplam|Oca|Şub|Nis|Haz|Tem|Ağu|Eyl|Eki|Kas|"
            r"Kaydet|Kapat|Vazgeç|Listede|Mevcut|Hedef|Durum|Hata|Uyarı|Sıfırla|Tümünü|İzlendi|İzleme)\b"
        )

        def _strip_js_comments(src: str) -> str:
            out, i, n, state, quote = [], 0, len(src), "code", ""
            while i < n:
                ch = src[i]
                nxt = src[i + 1] if i + 1 < n else ""
                if state == "code":
                    if ch == "/" and nxt == "/":
                        state = "line"
                        i += 2
                        continue
                    if ch == "/" and nxt == "*":
                        state = "block"
                        i += 2
                        continue
                    if ch in ('"', "'", "`"):
                        state = "str"
                        quote = ch
                        out.append(ch)
                    else:
                        out.append(ch)
                elif state == "line":
                    if ch == "\n":
                        state = "code"
                        out.append("\n")
                elif state == "block":
                    if ch == "*" and nxt == "/":
                        state = "code"
                        i += 2
                        continue
                    if ch == "\n":
                        out.append("\n")
                elif state == "str":
                    out.append(ch)
                    if ch == "\\" and i + 1 < n:
                        out.append(src[i + 1])
                        i += 2
                        continue
                    if ch == quote:
                        state = "code"
                i += 1
            return "".join(out)

        def _is_allowlisted(filename: str, line: str) -> bool:
            s = line.strip()
            if filename == "state.js":
                if s.startswith("genres:") or s.startswith("synopsis:"):
                    return True
                if "activeGenreFilter = 'Tümü'" in s:
                    return True
                if "'Başyapıtlarım':" in s or "'Sırada İzleyeceklerim':" in s:
                    return True
            if filename == "catalog.js":
                if "activeGenreFilter === 'Tümü'" in s:
                    return True
                if "/^Bölüm\\s*\\d+$/i.test(" in s:
                    return True
                if "_foldTurkishChar" in s or "'ı': 'i', 'İ': 'i'" in s:
                    return True
            if filename == "offline_vault.js":
                if "[^a-z0-9çğıöşü]" in s:
                    return True
            return False

        offenders = []
        for fname in sorted(os.listdir(js_dir)):
            if not fname.endswith(".js") or fname == "i18n.js":
                continue
            raw = _read_text(os.path.join("static", "js", fname))
            cleaned = _strip_js_comments(raw)
            for lineno, line in enumerate(cleaned.splitlines(), 1):
                if (tr_diac.search(line) or tr_words.search(line)) and not _is_allowlisted(fname, line):
                    offenders.append(f"{fname}:L{lineno}: {line.strip()[:120]}")

        self.assertEqual(offenders, [], f"Hardcoded Turkish UI strings remain in JS modules:\n" + "\n".join(offenders))

    def test_all_t_keys_exist_in_tr_en_de(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node runtime unavailable")

        js_dir = os.path.join(PROJECT_ROOT, "static", "js")
        referenced = set()
        for fname in sorted(os.listdir(js_dir)):
            if not fname.endswith(".js"):
                continue
            code = _read_text(os.path.join("static", "js", fname))
            for m in re.finditer(r"(?<![A-Za-z0-9_])t\(\s*(['\"])([a-z0-9_.]+)\1", code):
                referenced.add((fname, m.group(2)))

        index_html = _read_text("index.html")
        for m in re.finditer(r'data-i18n(?:-[a-z-]+)?="([a-z0-9_.]+)"', index_html):
            referenced.add(("index.html", m.group(1)))

        i18n_path = os.path.join(js_dir, "i18n.js")
        script = r"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync(process.argv[1], 'utf8');
const ctx = { console, window: {}, navigator: { language: 'en-US' }, localStorage: { getItem: () => null, setItem: () => {} } };
vm.createContext(ctx);
vm.runInContext(code + '\nthis.__DICT = I18N_DICT;', ctx);
console.log(JSON.stringify(ctx.__DICT));
"""
        proc = subprocess.run([node, "-e", script, i18n_path], capture_output=True, text=True, check=True)
        dicts = json.loads(proc.stdout.strip())

        missing = []
        for src, key in sorted(referenced):
            for lang in ("tr", "en", "de"):
                val = dicts.get(lang, {}).get(key)
                if not isinstance(val, str) or not val.strip():
                    missing.append(f"{src}:{lang}:{key}")
        self.assertEqual(missing, [], f"Missing or empty i18n keys: {missing}")

        tr_en_leak = re.compile(r"[çğıöşüÇĞİÖŞÜ]")
        tr_de_leak = re.compile(r"[çğışÇĞİŞ]")
        tr_words = re.compile(
            r"\b(Saat|Seri|Serisi|Rekor|Favoriler|Biten|Toplam|Oca|Şub|Nis|Haz|Tem|Ağu|Eyl|Eki|Kas|"
            r"Kaydet|Kapat|Vazgeç|Listede|Tümünü|İzlendi|İzleme)\b"
        )
        leaked = []
        for key, val in dicts["en"].items():
            if tr_en_leak.search(val) or tr_words.search(val):
                leaked.append(f"en:{key}={val!r}")
        for key, val in dicts["de"].items():
            if tr_de_leak.search(val) or tr_words.search(val):
                leaked.append(f"de:{key}={val!r}")
        self.assertEqual(leaked, [], f"Turkish text leaked into EN/DE dictionaries: {leaked[:15]}")

    def test_dynamic_episode_title_and_localized_synopsis_helpers(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node runtime unavailable")

        i18n_path = os.path.join(PROJECT_ROOT, "static", "js", "i18n.js")
        script = r"""
const fs = require('fs');
const vm = require('vm');
const code = fs.readFileSync(process.argv[1], 'utf8');
const ctx = {
  console,
  window: {},
  navigator: { language: 'en-US' },
  localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); } }
};
vm.createContext(ctx);
vm.runInContext(code + '\n' + [
  'this.__RUN = function () {',
  '  var epGeneric = { title: "Bölüm 3", episodeNumber: 3 };',
  '  var epCustom = { title: "The Awakening", episodeNumber: 4 };',
  '  var animeMixed = {',
  '    id: "steins-gate",',
  '    synopsis: "Türkçe yerel açıklama özetidir.",',
  '    synopsisLang: "tr",',
  '    descriptions: { tr: "Türkçe yerel açıklama özetidir.", en: "Okabe discovers time travel.", de: "Okabe entdeckt Zeitreisen." }',
  '  };',
  '  var animeTrOnly = {',
  '    id: "parasyte-the-maxim",',
  '    synopsis: "17 yaşındaki lise öğrencisi Shinichi Izumi, insan beynini ele geçirmeye çalışan uzaylı asalaklarla savaşır.",',
  '    synopsisLang: "tr",',
  '    descriptions: { tr: "17 yaşındaki lise öğrencisi Shinichi Izumi..." }',
  '  };',
  '  var out = {};',
  '  ["tr", "en", "de"].forEach(function (lang) {',
  '    setLanguage(lang, { skipApply: true, skipPersist: true });',
  '    out[lang] = {',
  '      epGen: formatEpisodeDisplayTitle(epGeneric),',
  '      epCust: formatEpisodeDisplayTitle(epCustom),',
  '      synMixed: getLocalizedSynopsis(animeMixed),',
  '      synTrOnly: getLocalizedSynopsis(animeTrOnly),',
  '      btnMixed: shouldShowSynopsisTranslateBtn(animeMixed),',
  '      btnTrOnly: shouldShowSynopsisTranslateBtn(animeTrOnly),',
  '      btnEnFallback: shouldShowSynopsisTranslateBtn({',
  '        id: "kimetsu-movie",',
  '        synopsis: "Kimetsu no Yaiba serisi.",',
  '        synopsisLang: "",',
  '        descriptions: { en: "Tanjiro enters the Infinity Castle." }',
  '      })',
  '    };',
  '  });',
  '  return out;',
  '};'
].join('\n'), ctx);
console.log(JSON.stringify(ctx.__RUN()));
"""
        proc = subprocess.run([node, "-e", script, i18n_path], capture_output=True, text=True, encoding="utf-8", check=True)
        res = json.loads(proc.stdout.strip())
        self.assertEqual(res["tr"]["epGen"], "Bölüm 3")
        self.assertEqual(res["en"]["epGen"], "Episode 3")
        self.assertEqual(res["de"]["epGen"], "Folge 3")
        for lang in ("tr", "en", "de"):
            self.assertEqual(res[lang]["epCust"], "The Awakening")

        self.assertEqual(res["tr"]["synMixed"], "Türkçe yerel açıklama özetidir.")
        self.assertEqual(res["en"]["synMixed"], "Okabe discovers time travel.")
        self.assertEqual(res["de"]["synMixed"], "Okabe entdeckt Zeitreisen.")
        self.assertEqual(res["en"]["synTrOnly"], "")
        self.assertEqual(res["de"]["synTrOnly"], "")
        self.assertTrue(len(res["tr"]["synTrOnly"]) > 10)
        self.assertFalse(res["tr"]["btnMixed"])
        self.assertFalse(res["en"]["btnMixed"])
        self.assertFalse(res["de"]["btnMixed"])
        self.assertFalse(res["tr"]["btnTrOnly"])
        self.assertFalse(res["en"]["btnTrOnly"])
        self.assertFalse(res["de"]["btnTrOnly"])
        self.assertTrue(res["tr"]["btnEnFallback"])
        self.assertFalse(res["en"]["btnEnFallback"])
        self.assertTrue(res["de"]["btnEnFallback"])

    def test_gemini_translate_synopsis_caches_per_language_without_overwriting(self):
        from backend.library import MediaLibraryService
        from backend.integrations import GeminiAIService

        with tempfile.TemporaryDirectory() as tmp:
            lib_dir = os.path.join(tmp, "library")
            posters_dir = os.path.join(tmp, "posters")
            series_dir = os.path.join(lib_dir, "Monster")
            os.makedirs(series_dir, exist_ok=True)
            os.makedirs(posters_dir, exist_ok=True)
            with open(os.path.join(series_dir, "Monster - S01E01.mp4"), "wb") as vf:
                vf.write(b"\x00\x00\x00\x18ftypmp42" + (b"\x00" * 128))

            enrich_path = os.path.join(tmp, "enrich_cache.json")
            custom_meta_path = os.path.join(tmp, "custom_metadata.json")
            al_cache_path = os.path.join(tmp, "anilist_cache.json")

            with open(enrich_path, "w", encoding="utf-8") as ef:
                json.dump({
                    "monster": {
                        "animeId": "monster",
                        "description": "A brilliant surgeon saves a young boy.",
                        "descriptions": {"en": "A brilliant surgeon saves a young boy."}
                    }
                }, ef)

            lib_svc = MediaLibraryService(lib_dir, os.path.join(tmp, "missing.db"), posters_dir)
            lib_svc.disable_auto_posters = True

            with patch.object(server, "ENRICH_CACHE_PATH", enrich_path), \
                 patch.object(cfg, "ENRICH_CACHE_PATH", enrich_path), \
                 patch.object(server, "CUSTOM_METADATA_PATH", custom_meta_path), \
                 patch.object(cfg, "CUSTOM_METADATA_PATH", custom_meta_path), \
                 patch.object(server, "ANILIST_ACCOUNT_CACHE_PATH", al_cache_path), \
                 patch.object(cfg, "ANILIST_ACCOUNT_CACHE_PATH", al_cache_path), \
                 patch.object(GeminiAIService, "_call_gemini", side_effect=[
                     ("Ein brillanter Chirurg rettet ein Kind.", "gemini-test"),
                     ("Parlak bir cerrah küçük bir çocuğu kurtarır.", "gemini-test"),
                 ]) as mock_gemini:
                res_de = GeminiAIService.translate_synopsis(lib_svc, "monster", target_lang="de")
                self.assertEqual(res_de["lang"], "de")
                self.assertFalse(res_de["cached"])
                self.assertEqual(res_de["descriptions"]["de"], "Ein brillanter Chirurg rettet ein Kind.")
                self.assertEqual(res_de["descriptions"]["en"], "A brilliant surgeon saves a young boy.")

                # Second call in German should return immediately from cache without invoking Gemini
                res_de_cached = GeminiAIService.translate_synopsis(lib_svc, "monster", target_lang="de")
                self.assertTrue(res_de_cached["cached"])
                self.assertEqual(mock_gemini.call_count, 1)

                # Translating to Turkish must keep both German and English intact
                res_tr = GeminiAIService.translate_synopsis(lib_svc, "monster", target_lang="tr")
                self.assertEqual(res_tr["descriptions"]["de"], "Ein brillanter Chirurg rettet ein Kind.")
                self.assertEqual(res_tr["descriptions"]["en"], "A brilliant surgeon saves a young boy.")
                self.assertEqual(res_tr["descriptions"]["tr"], "Parlak bir cerrah küçük bir çocuğu kurtarır.")
                self.assertEqual(mock_gemini.call_count, 2)

                scanned = lib_svc.scan(force_refresh=True)
                descs = scanned["animes"][0]["descriptions"]
                self.assertEqual(descs.get("de"), "Ein brillanter Chirurg rettet ein Kind.")
                self.assertEqual(descs.get("en"), "A brilliant surgeon saves a young boy.")
                self.assertEqual(descs.get("tr"), "Parlak bir cerrah küçük bir çocuğu kurtarır.")


class TestScrubMarkerContracts(unittest.TestCase):
    def test_no_raw_svg_in_scrub_marker_title_and_snap_default_true(self):
        player_js = _read_text("static/js/player.js")
        state_js = _read_text("static/js/state.js")
        index_html = _read_text("index.html")

        self.assertNotIn('scrub-marker-dot ${p.type', "\n".join(
            ln for ln in player_js.splitlines() if "title=" in ln and "scrub-marker-dot" in ln
        ))
        marker_render_chunk = re.search(r"points\.forEach\(p\s*=>\s*\{([\s\S]*?)^\s*\}\);", player_js, re.M)
        self.assertIsNotNone(marker_render_chunk)
        self.assertNotIn("renderIcon(", marker_render_chunk.group(0))
        self.assertNotIn("title=", marker_render_chunk.group(0))
        self.assertIn("data-marker-time", marker_render_chunk.group(0))
        self.assertIn("snapMarkers: true", state_js)
        self.assertIn("psetSnapMarkersToggle", index_html)
        self.assertIn("gsetSnapMarkersToggle", index_html)


class TestAsciiLaunchersAndZeroPersonalResidue(unittest.TestCase):
    def test_launchers_and_ascii_only_filenames(self):
        self.assertTrue(os.path.isfile(os.path.join(PROJECT_ROOT, "start.bat")))
        self.assertTrue(os.path.isfile(os.path.join(PROJECT_ROOT, "stop.bat")))
        self.assertTrue(os.path.isfile(os.path.join(PROJECT_ROOT, "start.sh")))
        self.assertFalse(os.path.exists(os.path.join(PROJECT_ROOT, "BASLAT.bat")))

        non_ascii = []
        for root, dirs, files in os.walk(PROJECT_ROOT):
            dirs[:] = [d for d in dirs if d not in (".git", "__pycache__")]
            for name in dirs + files:
                if any(ord(ch) >= 128 for ch in name):
                    non_ascii.append(os.path.join(root, name))
        self.assertEqual(non_ascii, [], f"Non-ASCII filenames found: {non_ascii}")

        start_bat = _read_text("start.bat")
        self.assertIn("pythonw", start_bat.lower())
        server_py = _read_text("server.py")
        self.assertIn("os.devnull", server_py)


class TestLifecycleAndFolderPickerApi(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="alcheire_life_")
        lib_dir = os.path.join(self.tmp_dir, "lib")
        posters_dir = os.path.join(self.tmp_dir, "posters")
        os.makedirs(lib_dir, exist_ok=True)
        os.makedirs(posters_dir, exist_ok=True)
        state_path = os.path.join(self.tmp_dir, "user_state.json")
        self._state_patcher_srv = patch.object(server, "USER_STATE_PATH", state_path)
        self._state_patcher_cfg = patch.object(cfg, "USER_STATE_PATH", state_path)
        self._state_patcher_srv.start()
        self._state_patcher_cfg.start()
        lib_service = server.MediaLibraryService(lib_dir, os.path.join(self.tmp_dir, "missing.db"), posters_dir)
        lib_service.scan(force_refresh=True)
        self.httpd = server.CustomThreadingHTTPServer(
            ("127.0.0.1", 0),
            server.StreamingRequestHandler,
            lib_service,
            lib_dir,
            posters_dir,
        )
        self.port = self.httpd.server_port
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self._state_patcher_srv.stop()
        self._state_patcher_cfg.stop()
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _req(self, method: str, path: str, body=None, headers=None):
        data = None
        req_headers = dict(headers or {})
        if body is not None:
            if isinstance(body, str):
                data = body.encode("utf-8")
            else:
                data = json.dumps(body).encode("utf-8")
                req_headers.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_auto_stop_watchdog_and_heartbeat_beacon(self):
        st, info = self._req("GET", "/api/library-config")
        self.assertEqual(st, 200)
        self.assertIn("folderPickerSupported", info)

        st_get, as_get = self._req("GET", "/api/server/auto-stop")
        self.assertEqual(st_get, 200)
        self.assertIn("enabled", as_get)

        st_post, as_post = self._req("POST", "/api/server/auto-stop", {"enabled": True})
        self.assertEqual(st_post, 200)
        self.assertTrue(as_post["enabled"])

        # sendBeacon sends text/plain payload by default
        st_hb1, hb1 = self._req(
            "POST",
            "/api/server/heartbeat",
            json.dumps({"clientId": "tab-qa-1", "event": "ping"}),
            headers={"Content-Type": "text/plain;charset=UTF-8"},
        )
        self.assertEqual(st_hb1, 200)
        self.assertEqual(hb1["activeClients"], 1)
        self.assertFalse(self.httpd.should_auto_stop())

        # Unload starts grace window; should not trigger before 30s
        st_hb2, hb2 = self._req("POST", "/api/server/heartbeat", {"clientId": "tab-qa-1", "event": "unload"})
        self.assertEqual(st_hb2, 200)
        self.assertEqual(hb2["activeClients"], 0)
        self.assertFalse(self.httpd.should_auto_stop(now_ts=time.monotonic() + 5.0))

        # Active video stream must prevent auto-stop even after 60s
        self.httpd.begin_active_stream()
        try:
            self.assertFalse(self.httpd.should_auto_stop(now_ts=time.monotonic() + 60.0))
        finally:
            self.httpd.end_active_stream()

        # Simulate elapsed grace & inactivity > 35s with zero streams/clients
        future = time.monotonic() + 40.0
        self.assertTrue(self.httpd.should_auto_stop(now_ts=future))

        # Reset flag cleanly
        self._req("POST", "/api/server/auto-stop", {"enabled": False})

    def test_pick_folder_rejects_non_localhost(self):
        with patch.object(server.StreamingRequestHandler, "_is_localhost_client", return_value=False):
            st, _ = self._req("POST", "/api/system/pick-folder", {})
            self.assertEqual(st, 403)


if __name__ == "__main__":
    unittest.main()
