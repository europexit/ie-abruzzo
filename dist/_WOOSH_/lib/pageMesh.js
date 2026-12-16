/**
 * @file pageMesh.js
 * @description Modular zero-dependency offline-first search engine for WOOSH CMS.
 * Provides pure ES module functions for tokenization, 6-language stemming,
 * DOM page index extraction, IndexedDB inverted-index persistence (with test-only
 * in-memory fallback), sitemap-driven incremental syncing, query ranking with AbortSignal
 * cancellation and pre-normalized page caching, canonical URL resolution, and
 * file saving integrated with Woosh's fileIO and sitemap-generator infrastructure.
 *
 * @license AGPL-3.0-only
 */
import { escapeHtml, testStorage } from "./utils.js";
import { isSystemFolderPath } from "./sitemap-generator.js";
import { DEFAULT_SITEMAP_PATH, resolveConfiguredSystemFolder } from "./siteConfigStore.js";
import { saveFileSmart, deleteFileSmart, downloadAsBlob } from "./fileIO.js";
import { fetchWithRetry, runWithConcurrency } from "./net.js";

/** Default filename suffix appended to indexed pages for PageMesh JSON search indexes. */
export const DEFAULT_INDEX_SUFFIX = "_pm.json";

/**
 * Optional localStorage key name storing a custom root-relative folder for PageMesh indexes.
 * When `null` or when the localStorage entry is unset/empty, indexes are stored in the same
 * folder as the indexed page.
 */
export const PM_INDEX_FOLDER_KEY = "pagemesh-folder";

/**
 * Optional localStorage key name storing a custom filename suffix for PageMesh indexes.
 * When `null` or when the localStorage entry is unset/empty, defaults to `"_pm.json"`.
 */
export const PM_INDEX_SUFFIX_KEY = "pagemesh-suffix";

// ==========================================
// 1. BROWSER CAPABILITY & SANITIZATION HELPERS
// ==========================================

export function checkBrowserSupport() {
  const customElementsSupported =
    typeof window !== "undefined" &&
    "customElements" in window &&
    typeof window.customElements?.define === "function" &&
    typeof HTMLElement === "function";

  const indexedDBSupported =
    typeof window !== "undefined" &&
    "indexedDB" in window &&
    Boolean(window.indexedDB);

  const fetchSupported = typeof fetch === "function";
  const domParserSupported = typeof DOMParser === "function";
  const intlSegmenterSupported =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function";
  const stringNormalizeSupported = typeof String.prototype.normalize === "function";
  const localStorageSupported =
    typeof window !== "undefined" &&
    testStorage(window.localStorage, "__pagemesh_ls_test__");
  const blobDownloadSupported =
    typeof Blob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function";
  const customEventSupported = typeof CustomEvent === "function";

  const warnings = [];
  if (!customElementsSupported) {
    warnings.push({
      feature: "Custom Elements v1",
      severity: "critical",
      message: "This browser does not support Custom Elements (Web Components). <page-mesh-search> cannot mount natively.",
    });
  }
  if (!indexedDBSupported) {
    warnings.push({
      feature: "IndexedDB",
      severity: "warning",
      message: "IndexedDB is unavailable in this browser; PageMesh search index caching requires IndexedDB.",
    });
  }
  if (!fetchSupported) {
    warnings.push({
      feature: "Fetch API",
      severity: "critical",
      message: "Fetch API is unsupported. Sitemap and index file synchronization will not work.",
    });
  }
  if (!domParserSupported) {
    warnings.push({
      feature: "DOMParser",
      severity: "critical",
      message: "DOMParser is unsupported. XML sitemap parsing will not work.",
    });
  }
  if (!intlSegmenterSupported) {
    warnings.push({
      feature: "Intl.Segmenter",
      severity: "info",
      message: "Native Intl.Segmenter is unavailable; falling back to regex word tokenization.",
    });
  }
  if (!stringNormalizeSupported) {
    warnings.push({
      feature: "String.prototype.normalize",
      severity: "info",
      message: "Unicode NFD normalization is unavailable; diacritic folding may be limited.",
    });
  }
  if (!localStorageSupported) {
    warnings.push({
      feature: "localStorage",
      severity: "info",
      message: "localStorage is blocked or unavailable; edit mode session persistence is disabled.",
    });
  }
  if (!blobDownloadSupported) {
    warnings.push({
      feature: "Blob / ObjectURL",
      severity: "info",
      message: "Blob download APIs are unavailable; JSON index file downloads may not work.",
    });
  }

  return {
    supported: customElementsSupported && fetchSupported && domParserSupported,
    features: {
      customElements: customElementsSupported,
      indexedDB: indexedDBSupported,
      fetch: fetchSupported,
      domParser: domParserSupported,
      intlSegmenter: intlSegmenterSupported,
      stringNormalize: stringNormalizeSupported,
      localStorage: localStorageSupported,
      blobDownload: blobDownloadSupported,
      customEvent: customEventSupported,
    },
    warnings,
  };
}

export function sanitizeHref(url) {
  if (!url || typeof url !== "string") return "#";
  const trimmed = url.trim();
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return "#";
  return trimmed;
}

export function escapeCssIdent(ident) {
  if (!ident || typeof ident !== "string") return "";
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(ident);
  }
  return ident.replace(/([^\w-])/g, "\\$1");
}

// ==========================================
// 2. VENDORED TOKENIZERS & STEMMERS
// ==========================================

export const STOP_WORDS = {
  en: new Set(["a", "about", "above", "after", "again", "against", "all", "am", "an", "and", "any", "are", "aren't", "as", "at", "be", "because", "been", "before", "being", "below", "between", "both", "but", "by", "can", "can't", "cannot", "could", "couldn't", "did", "didn't", "do", "does", "doesn't", "doing", "don't", "down", "during", "each", "few", "for", "from", "further", "had", "hadn't", "has", "hasn't", "have", "haven't", "having", "he", "he'd", "he'll", "he's", "her", "here", "here's", "hers", "herself", "him", "himself", "his", "how", "how's", "i", "i'd", "i'll", "i'm", "i've", "if", "in", "into", "is", "isn't", "it", "it's", "its", "itself", "let's", "me", "more", "most", "mustn't", "my", "myself", "no", "nor", "not", "of", "off", "on", "once", "only", "or", "other", "ought", "our", "ours", "ourselves", "out", "over", "own", "same", "shan't", "she", "she'd", "she'll", "she's", "should", "shouldn't", "so", "some", "such", "than", "that", "that's", "the", "their", "theirs", "them", "themselves", "then", "there", "there's", "these", "they", "they'd", "they'll", "they're", "they've", "this", "those", "through", "to", "too", "under", "until", "up", "very", "was", "wasn't", "we", "we'd", "we'll", "we're", "we've", "were", "weren't", "what", "what's", "when", "when's", "where", "where's", "which", "while", "who", "who's", "whom", "why", "why's", "with", "won't", "would", "wouldn't", "you", "you'd", "you'll", "you're", "you've", "your", "yours", "yourself", "yourselves"]),
  es: new Set(["el", "la", "los", "las", "un", "una", "unos", "unas", "y", "e", "o", "u", "de", "del", "a", "al", "en", "para", "por", "con", "sin", "sobre", "este", "esta", "estos", "estas", "que", "como", "cuando", "donde", "pero", "mas", "si", "no"]),
  fr: new Set(["le", "la", "les", "un", "une", "des", "du", "de", "et", "ou", "a", "au", "aux", "en", "dans", "par", "pour", "avec", "sans", "sur", "ce", "cet", "cette", "ces", "qui", "que", "quoi", "dont", "mais", "donc", "or", "ni", "car", "ne", "pas"]),
  de: new Set(["der", "die", "das", "den", "dem", "des", "ein", "eine", "eines", "einem", "einen", "einer", "und", "oder", "aber", "in", "im", "von", "vom", "zu", "zum", "zur", "mit", "auf", "fur", "nach", "bei", "uber", "unter", "ist", "sind", "war", "waren", "wird", "werden", "nicht"]),
  it: new Set(["il", "lo", "la", "i", "gli", "le", "un", "uno", "una", "di", "del", "della", "dei", "degli", "delle", "a", "al", "alla", "ai", "agli", "alle", "da", "dal", "in", "nel", "con", "su", "per", "tra", "fra", "e", "o", "ma", "se", "non", "che"]),
  pt: new Set(["o", "a", "os", "as", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das", "em", "no", "na", "nos", "nas", "por", "pelo", "pela", "pelos", "pelas", "com", "sem", "para", "e", "ou", "mas", "se", "nao", "que", "como"]),
};

export function normalizeText(str) {
  if (!str) return "";
  const lower = String(str).toLowerCase();
  if (typeof lower.normalize === "function") {
    return lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  return lower;
}

export function porterStemmerEn(w) {
  const step2list = {
    ational: "ate", tional: "tion", enci: "ence", anci: "ance",
    izer: "ize", bli: "ble", alli: "al", entli: "ent", eli: "e",
    ousli: "ous", ization: "ize", ation: "ate", ator: "ate",
    alism: "al", iveness: "ive", fulness: "ful", ousness: "ous",
    aliti: "al", iviti: "ive", biliti: "ble", logi: "log",
  };
  const step3list = {
    icate: "ic", ative: "", alize: "al", iciti: "ic",
    ical: "ic", ful: "", ness: "",
  };
  const c = "[^aeiou]";
  const v = "[aeiouy]";
  const C = c + "[^aeiouy]*";
  const V = v + "[aeiou]*";
  const mgr0 = "^(" + C + ")?" + V + C;
  const meq1 = "^(" + C + ")?" + V + C + "(" + V + ")?$";
  const mgr1 = "^(" + C + ")?" + V + C + V + C;
  const s_v = "^(" + C + ")?" + v;

  if (w.length < 3) return w;
  const firstch = w.slice(0, 1);
  if (firstch === "y") w = firstch.toUpperCase() + w.slice(1);

  let re = /^(.+?)(ss|i)es$/;
  let re2 = /^(.+?)([^s])s$/;
  if (re.test(w)) w = w.replace(re, "$1$2");
  else if (re2.test(w)) w = w.replace(re2, "$1$2");

  re = /^(.+?)eed$/;
  re2 = /^(.+?)(ed|ing)$/;
  if (re.test(w)) {
    const fp = re.exec(w);
    if (fp && new RegExp(mgr0).test(fp[1])) w = w.slice(0, -1);
  } else if (re2.test(w)) {
    const fp = re2.exec(w);
    if (fp && new RegExp(s_v).test(fp[1])) {
      w = fp[1];
      if (/(at|bl|iz)$/.test(w)) w += "e";
      else if (new RegExp("([^aeiouylsz])\\1$").test(w)) w = w.slice(0, -1);
      else if (new RegExp("^" + C + v + "[^aeiouwxy]$").test(w)) w += "e";
    }
  }

  re = /^(.+?)y$/;
  if (re.test(w)) {
    const fp = re.exec(w);
    if (fp && new RegExp(s_v).test(fp[1])) w = fp[1] + "i";
  }

  re = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/;
  if (re.test(w)) {
    const fp = re.exec(w);
    if (fp && new RegExp(mgr0).test(fp[1])) w = fp[1] + step2list[fp[2]];
  }

  re = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/;
  if (re.test(w)) {
    const fp = re.exec(w);
    if (fp && new RegExp(mgr0).test(fp[1])) w = fp[1] + step3list[fp[2]];
  }

  re = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/;
  re2 = /^(.+?)(s|t)(ion)$/;
  if (re.test(w)) {
    const fp = re.exec(w);
    if (fp && new RegExp(mgr1).test(fp[1])) w = fp[1];
  } else if (re2.test(w)) {
    const fp = re2.exec(w);
    if (fp && new RegExp(mgr1).test(fp[1] + fp[2])) w = fp[1] + fp[2];
  }

  re = /^(.+?)e$/;
  if (re.test(w)) {
    const fp = re.exec(w);
    if (
      fp &&
      (new RegExp(mgr1).test(fp[1]) ||
        (new RegExp(meq1).test(fp[1]) && !new RegExp("^" + C + v + "[^aeiouwxy]$").test(fp[1])))
    ) {
      w = fp[1];
    }
  }
  re = /ll$/;
  if (re.test(w) && new RegExp(mgr1).test(w)) w = w.slice(0, -1);
  if (firstch === "y") w = firstch.toLowerCase() + w.slice(1);
  return w;
}

export function stemWesternEuropean(word, lang) {
  if (!word || word.length < 3) return normalizeText(word);
  const w = normalizeText(word);
  const baseLang = typeof lang === "string" && lang.trim() ? lang.split("-")[0].toLowerCase() : "en";

  switch (baseLang) {
    case "es":
      return w.replace(/(aciones|acion|idades|idad|abamos|ieron|iendo|ieras|asteis|ando|aban|abas|aron|aste|ados|adas|idos|idas|mente|osos|osas|ezas|aba|ado|ada|ido|ida|eza|oso|osa)$/i, "");
    case "fr":
      return w.replace(/(issements|issement|atrices|atrice|ateurs|ateur|ations|ation|ements|ement|ances|ance|ieres|iere|eries|erie|ables|able|ibles|ible|ismes|isme|istes|iste|ites|ite|eaux|eau|euse|eux|iers|ier)$/i, "");
    case "de":
      return w.replace(/(ern|em|er|en|es|st|e)$/i, "");
    case "it":
      return w.replace(/(amenti|amento|amente|azioni|azione|atori|atore|atrici|atrice|ibili|ibile|abili|abile|ismi|ismo|isti|ista|mente|ita)$/i, "");
    case "pt":
      return w.replace(/(amentos|amento|adoras|adora|adores|ador|idades|idade|acoes|acao|ismos|ismo|istas|ista|mente|osos|osas|ezas|eza|oso|osa)$/i, "");
    case "en":
    default:
      return porterStemmerEn(w);
  }
}

export function tokenize(text, lang = "en") {
  if (!text || typeof text !== "string") return [];
  const safeLang = typeof lang === "string" && lang.trim() ? lang.trim() : "en";
  const baseLang = safeLang.split("-")[0].toLowerCase();
  const stopWords = STOP_WORDS[baseLang] || STOP_WORDS.en;
  const tokens = [];

  let segmented = false;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      const segmenter = new Intl.Segmenter(safeLang, { granularity: "word" });
      for (const segment of segmenter.segment(text)) {
        if (segment.isWordLike) {
          const raw = segment.segment.trim();
          const clean = normalizeText(raw);
          if (clean.length >= 2 && !stopWords.has(clean) && !/^\d+$/.test(clean)) {
            const stem = stemWesternEuropean(clean, baseLang);
            tokens.push({ raw, clean, stem });
          }
        }
      }
      segmented = true;
    } catch {
      segmented = false;
    }
  }

  if (!segmented) {
    const words = text.match(/[\p{L}\p{N}]+/gu) || [];
    for (const raw of words) {
      const clean = normalizeText(raw);
      if (clean.length >= 2 && !stopWords.has(clean) && !/^\d+$/.test(clean)) {
        const stem = stemWesternEuropean(clean, baseLang);
        tokens.push({ raw, clean, stem });
      }
    }
  }
  return tokens;
}

// ==========================================
// 3. INDEXEDDB PERSISTENCE ENGINE
// ==========================================

const DB_NAME = "PageMeshSearchDB";
const DB_VERSION = 1;
const isTestEnv = typeof process !== "undefined" && Boolean(process.versions?.node);

function buildInvertedMap(pagesList) {
  const invertedMap = new Map();
  pagesList.forEach((page) => {
    if (!page || !page.terms) return;
    const canonicalUrl = canonicalizeUrlKey(page.url);
    for (const [stem, termData] of Object.entries(page.terms)) {
      if (!invertedMap.has(stem)) {
        invertedMap.set(stem, { stem, postings: [] });
      }
      invertedMap.get(stem).postings.push({
        url: page.url,
        canonicalUrl,
        tf: termData.tf || 1,
        headings: termData.headings || [],
        positions: termData.positions || [],
      });
    }
  });
  return invertedMap;
}

export class PageMeshDB {
  constructor() {
    this.db = null;
    this.openPromise = null;
    this.usingMemoryFallback = false;
    this.fallbackReason = null;
    this.memMeta = isTestEnv ? new Map() : null;
    this.memPages = isTestEnv ? new Map() : null;
    this.memCanonicalPages = isTestEnv ? new Map() : null;
    this.memInverted = isTestEnv ? new Map() : null;
  }

  _activateMemoryFallback(reason) {
    if (!isTestEnv) {
      throw new Error(reason || "IndexedDB unavailable");
    }
    this.usingMemoryFallback = true;
    this.fallbackReason = reason || "IndexedDB unavailable";
    this.db = null;
    this.openPromise = null;
  }

  async open() {
    if (isTestEnv && this.usingMemoryFallback) return null;
    if (this.db) return this.db;
    if (this.openPromise) return this.openPromise;

    if (typeof window === "undefined" || !("indexedDB" in window) || !window.indexedDB) {
      if (isTestEnv) {
        this._activateMemoryFallback("IndexedDB API not supported in test environment");
        return null;
      }
      throw new Error("IndexedDB API is not supported in this browser.");
    }

    this.openPromise = new Promise((resolve, reject) => {
      try {
        const req = window.indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains("meta")) {
            db.createObjectStore("meta", { keyPath: "key" });
          }
          if (!db.objectStoreNames.contains("pages")) {
            db.createObjectStore("pages", { keyPath: "url" });
          }
          if (!db.objectStoreNames.contains("inverted")) {
            db.createObjectStore("inverted", { keyPath: "stem" });
          }
        };

        req.onsuccess = (e) => {
          const db = e.target.result;
          db.onversionchange = () => {
            db.close();
            this.db = null;
          };
          this.db = db;
          this.openPromise = null;
          resolve(db);
        };

        req.onerror = (e) => {
          const msg = e?.target?.error?.message || "IndexedDB open failed";
          if (isTestEnv) {
            this._activateMemoryFallback(msg);
            resolve(null);
          } else {
            this.openPromise = null;
            reject(new Error(msg));
          }
        };

        req.onblocked = () => {
          const msg = "IndexedDB blocked by another connection";
          if (isTestEnv) {
            this._activateMemoryFallback(msg);
            resolve(null);
          } else {
            this.openPromise = null;
            reject(new Error(msg));
          }
        };
      } catch (err) {
        const msg = err?.message || "IndexedDB threw during open";
        if (isTestEnv) {
          this._activateMemoryFallback(msg);
          resolve(null);
        } else {
          this.openPromise = null;
          reject(err instanceof Error ? err : new Error(msg));
        }
      }
    });

    return this.openPromise;
  }

  _rebuildMemInverted(pagesList) {
    if (!isTestEnv || !this.memInverted) return;
    this.memInverted = buildInvertedMap(pagesList);
  }

  async getMeta(key = "sync_state") {
    const db = await this.open();
    if (!db) {
      if (isTestEnv) return this.memMeta?.get(key) || null;
      throw new Error("IndexedDB is unavailable.");
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction("meta", "readonly");
        const req = tx.objectStore("meta").get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => (isTestEnv ? resolve(this.memMeta?.get(key) || null) : reject(req.error || new Error("IndexedDB read failed")));
        tx.onabort = () => (isTestEnv ? resolve(this.memMeta?.get(key) || null) : reject(tx.error || new Error("IndexedDB transaction aborted")));
      } catch (err) {
        if (isTestEnv) resolve(this.memMeta?.get(key) || null);
        else reject(err);
      }
    });
  }

  async setMeta(data) {
    if (isTestEnv && data && data.key && this.memMeta) {
      this.memMeta.set(data.key, data);
    }
    const db = await this.open();
    if (!db) {
      if (isTestEnv) return true;
      throw new Error("IndexedDB is unavailable.");
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction("meta", "readwrite");
        tx.objectStore("meta").put(data);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async getPage(url) {
    const canonical = canonicalizeUrlKey(url);
    const db = await this.open();
    if (!db) {
      if (isTestEnv) return this.memPages?.get(url) || this.memCanonicalPages?.get(canonical) || null;
      throw new Error("IndexedDB is unavailable.");
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction("pages", "readonly");
        const store = tx.objectStore("pages");
        const req = store.get(url);
        req.onsuccess = () => {
          if (req.result) {
            resolve(req.result);
          } else if (canonical && canonical !== url) {
            const req2 = store.get(canonical);
            req2.onsuccess = () => resolve(req2.result || (isTestEnv ? this.memCanonicalPages?.get(canonical) || null : null));
            req2.onerror = () => (isTestEnv ? resolve(this.memCanonicalPages?.get(canonical) || null) : reject(req2.error || new Error("IndexedDB read failed")));
          } else {
            resolve(isTestEnv ? this.memCanonicalPages?.get(canonical) || null : null);
          }
        };
        req.onerror = () => (isTestEnv ? resolve(this.memPages?.get(url) || this.memCanonicalPages?.get(canonical) || null) : reject(req.error || new Error("IndexedDB read failed")));
        tx.onabort = () => (isTestEnv ? resolve(this.memPages?.get(url) || this.memCanonicalPages?.get(canonical) || null) : reject(tx.error || new Error("IndexedDB transaction aborted")));
      } catch (err) {
        if (isTestEnv) resolve(this.memPages?.get(url) || this.memCanonicalPages?.get(canonical) || null);
        else reject(err);
      }
    });
  }

  async getAllPages() {
    const db = await this.open();
    if (!db) {
      if (isTestEnv) return Array.from(this.memPages?.values() || []);
      throw new Error("IndexedDB is unavailable.");
    }
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction("pages", "readonly");
        const req = tx.objectStore("pages").getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => (isTestEnv ? resolve(Array.from(this.memPages?.values() || [])) : reject(req.error || new Error("IndexedDB read failed")));
        tx.onabort = () => (isTestEnv ? resolve(Array.from(this.memPages?.values() || [])) : reject(tx.error || new Error("IndexedDB transaction aborted")));
      } catch (err) {
        if (isTestEnv) resolve(Array.from(this.memPages?.values() || []));
        else reject(err);
      }
    });
  }

  async savePagesAndRebuildInverted(pagesList, { replaceAll = true } = {}) {
    const safePages = Array.isArray(pagesList) ? pagesList.filter((p) => p && p.url) : [];
    let invertedMap;

    if (isTestEnv && this.memPages && this.memCanonicalPages) {
      if (replaceAll) {
        this.memPages.clear();
        this.memCanonicalPages.clear();
      }
      safePages.forEach((p) => {
        this.memPages.set(p.url, p);
        this.memCanonicalPages.set(canonicalizeUrlKey(p.url), p);
      });
      const allPagesForIndex = Array.from(this.memPages.values());
      this._rebuildMemInverted(allPagesForIndex);
      invertedMap = this.memInverted;
    } else {
      if (replaceAll) {
        invertedMap = buildInvertedMap(safePages);
      } else {
        const merged = new Map();
        const existing = await this.getAllPages();
        existing.forEach((p) => {
          if (p?.url) merged.set(p.url, p);
        });
        safePages.forEach((p) => merged.set(p.url, p));
        invertedMap = buildInvertedMap(Array.from(merged.values()));
      }
    }

    const db = await this.open();
    if (!db) {
      if (isTestEnv) return true;
      throw new Error("IndexedDB is unavailable.");
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(["pages", "inverted"], "readwrite");
        const pagesStore = tx.objectStore("pages");
        const invertedStore = tx.objectStore("inverted");

        if (replaceAll) {
          pagesStore.clear();
        }
        safePages.forEach((p) => pagesStore.put(p));

        invertedStore.clear();
        for (const entry of invertedMap.values()) {
          invertedStore.put(entry);
        }

        tx.oncomplete = () => resolve(true);
        tx.onerror = (e) => {
          console.warn("PageMesh: IndexedDB write error:", e?.target?.error);
          resolve(false);
        };
        tx.onabort = () => resolve(false);
      } catch (e) {
        console.warn("PageMesh: IndexedDB transaction failed:", e);
        resolve(false);
      }
    });
  }

  _searchMemPostings(allTerms) {
    if (!isTestEnv || !this.memInverted) return [];
    const resultsMap = new Map();
    for (const term of allTerms) {
      if (this.memInverted.has(term)) {
        resultsMap.set(term, this.memInverted.get(term));
      }
      if (term.length >= 2) {
        let count = 0;
        for (const [stem, entry] of this.memInverted.entries()) {
          if (stem.startsWith(term) && !resultsMap.has(stem)) {
            resultsMap.set(stem, entry);
            count++;
            if (count >= 30) break;
          }
        }
      }
    }
    return Array.from(resultsMap.values());
  }

  async searchPostings(stems, prefixes = []) {
    const allTerms = [...new Set([...stems, ...prefixes])].filter(Boolean);
    if (allTerms.length === 0) return [];

    const db = await this.open();
    if (!db) {
      if (isTestEnv) return this._searchMemPostings(allTerms);
      throw new Error("IndexedDB is unavailable.");
    }

    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction("inverted", "readonly");
        const store = tx.objectStore("inverted");
        const resultsMap = new Map();
        let pending = allTerms.length;
        let resolved = false;

        const finish = () => {
          if (!resolved) {
            resolved = true;
            resolve(Array.from(resultsMap.values()));
          }
        };

        const doneTerm = () => {
          pending--;
          if (pending <= 0) finish();
        };

        tx.onerror = () => {
          if (!resolved) {
            resolved = true;
            if (isTestEnv) resolve(this._searchMemPostings(allTerms));
            else reject(tx.error || new Error("IndexedDB search failed"));
          }
        };
        tx.onabort = () => {
          if (!resolved) {
            resolved = true;
            if (isTestEnv) resolve(this._searchMemPostings(allTerms));
            else reject(tx.error || new Error("IndexedDB search aborted"));
          }
        };

        allTerms.forEach((term) => {
          const req = store.get(term);
          req.onsuccess = () => {
            if (req.result) {
              resultsMap.set(req.result.stem, req.result);
            }

            if (term.length >= 2 && typeof IDBKeyRange !== "undefined") {
              try {
                const range = IDBKeyRange.bound(term, term + "\uffff", false, false);
                const cursorReq = store.openCursor(range);
                let count = 0;
                cursorReq.onsuccess = (e) => {
                  const cursor = e.target.result;
                  if (cursor && count < 30) {
                    if (!resultsMap.has(cursor.value.stem)) {
                      resultsMap.set(cursor.value.stem, cursor.value);
                    }
                    count++;
                    cursor.continue();
                  } else {
                    doneTerm();
                  }
                };
                cursorReq.onerror = () => doneTerm();
              } catch {
                doneTerm();
              }
            } else {
              doneTerm();
            }
          };
          req.onerror = () => doneTerm();
        });
      } catch (err) {
        if (isTestEnv) resolve(this._searchMemPostings(allTerms));
        else reject(err);
      }
    });
  }

  async deletePage(url) {
    const canonical = canonicalizeUrlKey(url);
    const existingPages = await this.getAllPages();
    const remaining = existingPages.filter((p) => {
      if (!p || !p.url) return false;
      return p.url !== url && canonicalizeUrlKey(p.url) !== canonical;
    });
    if (
      remaining.length === existingPages.length &&
      (!isTestEnv || (!this.memPages?.has(url) && !this.memCanonicalPages?.has(canonical)))
    ) {
      return false;
    }
    await this.savePagesAndRebuildInverted(remaining, { replaceAll: true });
    return true;
  }

  async clearAll() {
    if (isTestEnv) {
      this.memMeta?.clear();
      this.memPages?.clear();
      this.memCanonicalPages?.clear();
      this.memInverted?.clear();
    }

    const db = await this.open();
    if (!db) {
      if (isTestEnv) return true;
      throw new Error("IndexedDB is unavailable.");
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(["meta", "pages", "inverted"], "readwrite");
        tx.objectStore("meta").clear();
        tx.objectStore("pages").clear();
        tx.objectStore("inverted").clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }
}

// ==========================================
// 4. SITEMAP & PATH RESOLUTION UTILITIES
// ==========================================

export function parseTimeInterval(intervalStr) {
  if (!intervalStr) return 15 * 60 * 1000;
  const str = String(intervalStr).trim().toLowerCase();
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  const match = str.match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d)?$/);
  if (!match) return 15 * 60 * 1000;
  const val = parseFloat(match[1]);
  const unit = match[2] || "m";
  switch (unit) {
    case "s": return val * 1000;
    case "m": return val * 60 * 1000;
    case "h": return val * 60 * 60 * 1000;
    case "d": return val * 24 * 60 * 60 * 1000;
    default: return 15 * 60 * 1000;
  }
}

export function formatRelativeAge(timestamp) {
  if (!timestamp) return "Never indexed";
  const diff = Math.max(0, Date.now() - timestamp);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function isNewerLastmod(remoteLastmod, cachedLastmod) {
  if (!remoteLastmod) return false;
  if (!cachedLastmod) return true;
  const remoteTs = Date.parse(remoteLastmod);
  const cachedTs = Date.parse(cachedLastmod);
  if (!Number.isNaN(remoteTs) && !Number.isNaN(cachedTs)) {
    return remoteTs > cachedTs;
  }
  return String(remoteLastmod) > String(cachedLastmod);
}

/**
 * Canonicalizes absolute (https://...) and relative (/...) URLs to a consistent pathname key
 * so sitemap <loc> entries and per-page JSON index URLs always resolve identically.
 */
export function canonicalizeUrlKey(pageUrl) {
  let path = String(pageUrl || "/").trim();
  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {}
  }
  path = path.split("?")[0].split("#")[0];
  if (!path.startsWith("/")) path = "/" + path;
  if (path.length > 1 && path.endsWith("/")) {
    path = path.slice(0, -1);
  }
  return path || "/";
}

export function normalizePagePath(pageUrl) {
  const path = canonicalizeUrlKey(pageUrl);
  if (path === "/") return "/index";
  return path;
}

function readStorageKey(key) {
  if (key === null || key === undefined) return null;
  const cleanKey = String(key).trim();
  if (!cleanKey) return null;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(cleanKey);
    }
    if (typeof globalThis !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage.getItem(cleanKey);
    }
  } catch {}
  return null;
}

/**
 * Resolves the active index folder from an explicit override or `PM_INDEX_FOLDER_KEY` in `localStorage`.
 * Returns `""` when co-located with the indexed file (the default).
 */
export function resolveIndexFolder(indexFolder = undefined) {
  let raw = indexFolder;
  if (raw === undefined) {
    raw = readStorageKey(PM_INDEX_FOLDER_KEY);
  }
  if (raw === null || raw === undefined) return "";
  let clean = String(raw).trim().replace(/\/+$/, "");
  if (!clean) return "";
  if (!clean.startsWith("/")) clean = "/" + clean;
  return clean;
}

/**
 * Resolves the active index suffix from an explicit override or `PM_INDEX_SUFFIX_KEY` in `localStorage`.
 * Defaults to `"_pm.json"`.
 */
export function resolveIndexSuffix(indexSuffix = undefined) {
  let raw = indexSuffix;
  if (raw === undefined) {
    raw = readStorageKey(PM_INDEX_SUFFIX_KEY);
  }
  if (raw === null || raw === undefined) return DEFAULT_INDEX_SUFFIX;
  const clean = String(raw).trim();
  return clean || DEFAULT_INDEX_SUFFIX;
}

export function getIndexUrlForPage(pageUrl, indexFolder = undefined, indexSuffix = undefined) {
  const path = normalizePagePath(pageUrl);
  const folder = resolveIndexFolder(indexFolder);
  const suffix = resolveIndexSuffix(indexSuffix);

  return folder ? `${folder}${path}${suffix}` : `${path}${suffix}`;
}

export function getCandidateIndexUrls(pageUrl, indexFolder = undefined, indexSuffix = undefined) {
  const path = normalizePagePath(pageUrl);
  const folder = resolveIndexFolder(indexFolder);
  const suffix = resolveIndexSuffix(indexSuffix);

  const urls = [];
  const prefix = folder || "";

  urls.push(`${prefix}${path}${suffix}`);
  if (path === "/index") {
    urls.push(`${prefix}/index.html${suffix}`);
  } else if (!path.endsWith(".html") && !path.endsWith(".htm")) {
    urls.push(`${prefix}${path}/index.html${suffix}`);
    urls.push(`${prefix}${path}/index${suffix}`);
  }

  if (folder) {
    urls.push(`${path}${suffix}`);
    if (path === "/index") {
      urls.push(`/index.html${suffix}`);
    }
  }

  return [...new Set(urls)];
}

/**
 * Parses sitemap XML and filters out Woosh system folder entries.
 */
export function parseSitemapEntries(xmlText, systemFolder = resolveConfiguredSystemFolder(null)) {
  if (typeof DOMParser !== "function") {
    throw new Error("DOMParser is not supported in this browser");
  }
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, "application/xml");
  const parseError = xmlDoc.querySelector("parsererror");
  if (parseError) {
    throw new Error("Invalid XML in sitemap");
  }

  return Array.from(xmlDoc.querySelectorAll("url"))
    .map((node) => ({
      loc: node.querySelector("loc")?.textContent?.trim() || "",
      lastmod: node.querySelector("lastmod")?.textContent?.trim() || "",
    }))
    .filter((entry) => Boolean(entry.loc) && !isSystemFolderPath(entry.loc, systemFolder));
}

// ==========================================
// 5. PAGE INDEX BUILDER & WOOSH FILE PERSISTENCE
// ==========================================

function extractCleanText(el) {
  if (!el) return "";
  const visible = typeof el.innerText === "string" ? el.innerText.trim() : "";
  if (visible) return visible;
  return (el.textContent || "").replace(/\s+/g, " ").trim();
}

export function buildCurrentPageIndex(indexClass = "search-indexable", lang = "en", options = {}) {
  const root = options.rootElement || document;
  const safeClass = (indexClass || "search-indexable").trim().replace(/^\.+/, "");
  let elements = [];

  if (safeClass) {
    try {
      const selector = `.${escapeCssIdent(safeClass)}`;
      elements = Array.from(root.querySelectorAll(selector)).filter(
        (el) => !el.closest("page-mesh-search") && !el.closest("woosh-ui") && !el.closest("[data-woosh-artifact]")
      );
    } catch {
      elements = [];
    }
  }

  const pageUrl = options.url || (typeof window !== "undefined" ? window.location.pathname : "/") || "/";
  const h1Text = root.querySelector?.("h1")?.textContent?.trim();
  const title = options.title || h1Text || root.title || document.title || "Untitled Page";
  const metaDesc =
    options.description ||
    root.querySelector?.('meta[name="description"]')?.getAttribute("content") ||
    document.querySelector('meta[name="description"]')?.getAttribute("content") ||
    "";

  const sections = [];
  let combinedText = "";
  const headingTokenMap = new Map();

  const recordHeadingTokens = (headingLabel) => {
    const hTokens = tokenize(headingLabel, lang);
    hTokens.forEach((ht) => {
      if (!headingTokenMap.has(ht.stem)) {
        headingTokenMap.set(ht.stem, new Set());
      }
      headingTokenMap.get(ht.stem).add(headingLabel);
    });
  };

  recordHeadingTokens(title);

  if (elements.length > 0) {
    elements.forEach((el, index) => {
      const headings = Array.from(el.querySelectorAll("h1, h2, h3, h4, h5, h6"));
      const headingText = headings.length > 0 ? headings[0].textContent.trim() : `Section ${index + 1}`;
      const headingId = el.id || headings[0]?.id || `section-${index + 1}`;
      const text = extractCleanText(el);
      combinedText += " " + text;

      recordHeadingTokens(headingText);

      sections.push({
        id: headingId,
        heading: headingText,
        text: text.replace(/\s+/g, " ").trim().slice(0, 300),
        anchor: `#${headingId}`,
      });
    });
  } else {
    // Prefer Woosh editable content / main container before full document.body
    const fallbackRoot =
      options.rootElement ||
      root.getElementById?.("woosh-editable-content") ||
      root.querySelector?.("block-editor, main") ||
      root.body ||
      document.body;

    const clone = fallbackRoot ? fallbackRoot.cloneNode(true) : null;
    if (clone) {
      clone
        .querySelectorAll("page-mesh-search, woosh-ui, [data-woosh-artifact], seo-auditor, script, style, noscript")
        .forEach((n) => n.remove());

      const headings = Array.from(clone.querySelectorAll("h2, h3"));
      if (headings.length > 0) {
        headings.forEach((h, idx) => {
          const headingText = h.textContent.trim();
          if (!headingText) return;
          const headingId = h.id || `section-${idx + 1}`;
          recordHeadingTokens(headingText);
          let snippet = "";
          let sib = h.nextElementSibling;
          while (sib && !/^H[1-6]$/.test(sib.tagName) && snippet.length < 280) {
            snippet += " " + extractCleanText(sib);
            sib = sib.nextElementSibling;
          }
          sections.push({
            id: headingId,
            heading: headingText,
            text: snippet.replace(/\s+/g, " ").trim().slice(0, 300),
            anchor: h.id ? `#${h.id}` : "#main-content",
          });
        });
      }
    }

    combinedText = extractCleanText(clone || fallbackRoot);
    if (sections.length === 0) {
      sections.push({
        id: "main-content",
        heading: title,
        text: combinedText.replace(/\s+/g, " ").trim().slice(0, 300),
        anchor: "#main-content",
      });
    }
  }

  const tokens = tokenize(`${title} ${metaDesc} ${combinedText}`, lang);
  const terms = {};
  tokens.forEach((t, pos) => {
    if (!terms[t.stem]) {
      const matchedHeadings = headingTokenMap.has(t.stem)
        ? Array.from(headingTokenMap.get(t.stem))
        : [];
      terms[t.stem] = { tf: 0, headings: matchedHeadings, positions: [] };
    }
    terms[t.stem].tf++;
    terms[t.stem].positions.push(pos);
  });

  return {
    version: 1,
    url: pageUrl,
    title,
    description: metaDesc || sections[0]?.text?.slice(0, 150) || "",
    lang,
    lastmod: new Date().toISOString(),
    sections,
    terms,
    totalWords: tokens.length,
  };
}

export function buildPageIndex(options = {}) {
  const { indexClass = "search-indexable", lang = "en", ...rest } = options;
  return buildCurrentPageIndex(indexClass, lang, rest);
}

/**
 * Persists a PageMesh index JSON file using Woosh's fileIO infrastructure.
 * Writes directly into the connected site folder when available, or downloads as JSON.
 */
export async function savePageIndexFile({
  pageIndex,
  indexFolder = undefined,
  indexSuffix = undefined,
  pageUrl,
  downloadOnly = false,
}) {
  const targetUrl = pageUrl || pageIndex?.url || (typeof window !== "undefined" ? window.location.pathname : "/");
  const indexPath = getIndexUrlForPage(targetUrl, indexFolder, indexSuffix);
  const filename = indexPath.split("/").pop() || `index${DEFAULT_INDEX_SUFFIX}`;
  const jsonStr = JSON.stringify(pageIndex, null, 2);

  if (downloadOnly) {
    downloadAsBlob(jsonStr, filename, "application/json");
    return { savedDirectly: false, path: indexPath, filename };
  }

  const types = [{ description: "JSON Files", accept: { "application/json": [".json"] } }];
  const res = await saveFileSmart(indexPath, jsonStr, filename, types, {
    kind: "search-index",
    isDependent: true,
  });
  return { ...res, path: indexPath, filename };
}

/**
 * Deletes the PageMesh search index for a deleted page, pruning it from `PageMeshDB`/`pagesMap`
 * and notifying WOOSH via the `woosh:delete-file` CustomEvent (with direct `deleteFileSmart` fallback).
 */
export async function deletePageIndex({
  pageUrl,
  db = null,
  pagesMap = null,
  indexFolder = undefined,
  indexSuffix = undefined,
  deleteFile = null,
} = {}) {
  const targetUrl = pageUrl || (typeof window !== "undefined" ? window.location.pathname : "/");
  const resolvedFolder = resolveIndexFolder(indexFolder);
  const resolvedSuffix = resolveIndexSuffix(indexSuffix);
  const indexPath = getIndexUrlForPage(targetUrl, resolvedFolder, resolvedSuffix);
  const candidatePaths = getCandidateIndexUrls(targetUrl, resolvedFolder, resolvedSuffix);
  const canonicalTarget = canonicalizeUrlKey(targetUrl);

  if (pagesMap && typeof pagesMap.delete === "function") {
    for (const key of Array.from(pagesMap.keys())) {
      const entry = pagesMap.get(key);
      if (
        key === targetUrl ||
        canonicalizeUrlKey(key) === canonicalTarget ||
        (entry?.url && canonicalizeUrlKey(entry.url) === canonicalTarget)
      ) {
        pagesMap.delete(key);
      }
    }
  }

  if (db && typeof db.deletePage === "function") {
    await db.deletePage(targetUrl);
  }

  let handledByBus = false;
  let results = [];

  if (typeof deleteFile === "function") {
    const res = await deleteFile(indexPath, candidatePaths);
    results = Array.isArray(res) ? res : [res].filter(Boolean);
    handledByBus = true;
  } else {
    const pending = [];
    if (typeof document !== "undefined" && typeof CustomEvent === "function") {
      const detail = {
        path: indexPath,
        candidatePaths,
        pagePath: targetUrl,
        kind: "search-index",
        source: "page-mesh-search",
        reason: "page-deleted",
        handled: false,
        results,
        waitUntil: (p) => {
          if (p && typeof p.then === "function") pending.push(Promise.resolve(p));
        },
      };
      document.dispatchEvent(
        new CustomEvent("woosh:delete-file", {
          bubbles: true,
          composed: true,
          detail,
        })
      );
      if (pending.length > 0) {
        await Promise.allSettled(pending);
      }
      handledByBus = Boolean(detail.handled);
    }

    if (!handledByBus) {
      for (const candidate of candidatePaths) {
        try {
          const res = await deleteFileSmart(candidate);
          results.push(res);
        } catch {}
      }
    }
  }

  return {
    pageUrl: targetUrl,
    indexPath,
    candidatePaths,
    results,
    handledByBus,
  };
}

// ==========================================
// 6. SITEMAP SYNC, NORMALIZED CACHE & QUERY EXECUTION
// ==========================================

const normalizedPageWeakCache = new WeakMap();

export function getNormalizedPageView(page) {
  if (!page || typeof page !== "object") {
    return { title: "", desc: "", url: "", sections: [] };
  }
  const cached = normalizedPageWeakCache.get(page);
  if (cached && cached.lastmod === page.lastmod && cached.titleRaw === page.title) {
    return cached.view;
  }
  const view = {
    title: normalizeText(page.title || ""),
    desc: normalizeText(page.description || ""),
    url: normalizeText(page.url || ""),
    sections: Array.isArray(page.sections)
      ? page.sections.map((sec) => ({
          heading: normalizeText(sec.heading || ""),
          text: normalizeText(sec.text || ""),
        }))
      : [],
  };
  normalizedPageWeakCache.set(page, {
    lastmod: page.lastmod,
    titleRaw: page.title,
    view,
  });
  return view;
}

function buildCanonicalPagesLookup(pagesMap) {
  const canonicalLookup = new Map();
  for (const [key, page] of pagesMap.entries()) {
    if (!page) continue;
    if (page.url) canonicalLookup.set(canonicalizeUrlKey(page.url), page);
    canonicalLookup.set(canonicalizeUrlKey(key), page);
  }
  return canonicalLookup;
}

function throwIfAborted(signal) {
  if (!signal || !signal.aborted) return;
  if (typeof signal.throwIfAborted === "function") {
    signal.throwIfAborted();
  }
  if (typeof DOMException === "function") {
    throw new DOMException("The search operation was aborted.", "AbortError");
  }
  const err = new Error("The search operation was aborted.");
  err.name = "AbortError";
  throw err;
}

export async function syncSitemapIndexes({
  db,
  pagesMap,
  sitemapUrl = DEFAULT_SITEMAP_PATH,
  sitemapXml = null,
  sitemapEntries: providedEntries = null,
  indexFolder = undefined,
  indexSuffix = undefined,
  systemFolder = resolveConfiguredSystemFolder(null),
  force = false,
}) {
  let sitemapEntries = [];
  if (Array.isArray(providedEntries)) {
    sitemapEntries = providedEntries
      .map((entry) => ({
        loc: entry?.loc ? String(entry.loc).trim() : "",
        lastmod: entry?.lastmod ? String(entry.lastmod).trim() : "",
      }))
      .filter((entry) => Boolean(entry.loc) && !isSystemFolderPath(entry.loc, systemFolder));
  } else {
    let xmlText = sitemapXml;
    if (!xmlText) {
      if (typeof fetch !== "function") {
        throw new Error("Fetch API is not supported in this browser");
      }
      const response = await fetchWithRetry(sitemapUrl, { timeoutMs: 8000, retries: 1 });
      if (!response.ok) throw new Error(`HTTP ${response.status} fetching sitemap`);
      xmlText = await response.text();
    }
    sitemapEntries = parseSitemapEntries(xmlText, systemFolder);
  }

  if (sitemapEntries.length === 0) {
    return { total: 0, updated: 0, skipped: 0, failed: 0, timestamp: Date.now(), empty: true };
  }

  const normalizedIndexFolder = resolveIndexFolder(indexFolder);
  const normalizedIndexSuffix = resolveIndexSuffix(indexSuffix);
  const prevMeta = await db.getMeta("sync_state").catch(() => null);
  const scopeChanged = Boolean(
    prevMeta &&
      ((prevMeta.sitemapUrl && prevMeta.sitemapUrl !== sitemapUrl) ||
        (prevMeta.indexFolder !== undefined && prevMeta.indexFolder !== normalizedIndexFolder) ||
        (prevMeta.indexSuffix !== undefined && prevMeta.indexSuffix !== normalizedIndexSuffix))
  );
  const effectiveForce = Boolean(force || scopeChanged);

  const canonicalLookup = buildCanonicalPagesLookup(pagesMap);

  let updatedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const activeCanonicalUrls = new Set();
  const entriesToFetch = [];
  const orderedResults = new Array(sitemapEntries.length).fill(null);

  for (let i = 0; i < sitemapEntries.length; i++) {
    const entry = sitemapEntries[i];
    const canonicalLoc = canonicalizeUrlKey(entry.loc);
    activeCanonicalUrls.add(canonicalLoc);

    const cached = pagesMap.get(entry.loc) || canonicalLookup.get(canonicalLoc);
    const needsFetch = effectiveForce || !cached || !cached.lastmod || isNewerLastmod(entry.lastmod, cached.lastmod);
    if (!needsFetch && cached) {
      orderedResults[i] = cached;
      skippedCount++;
    } else {
      entriesToFetch.push({ entry, cached, index: i });
    }
  }

  await runWithConcurrency(
    entriesToFetch,
    async ({ entry, cached, index }) => {
      const candidateUrls = getCandidateIndexUrls(entry.loc, normalizedIndexFolder, normalizedIndexSuffix);
      let pageIndexData = null;
      const tried = new Set();

      for (const url of candidateUrls) {
        if (tried.has(url)) continue;
        tried.add(url);
        try {
          const idxRes = await fetchWithRetry(url, { timeoutMs: 6000, retries: 1 });
          if (idxRes.ok) {
            const parsedJson = await idxRes.json();
            if (parsedJson && typeof parsedJson === "object") {
              pageIndexData = parsedJson;
              break;
            }
          }
        } catch {}
      }

      if (pageIndexData) {
        pageIndexData.lastmod = entry.lastmod || pageIndexData.lastmod || new Date().toISOString();
        pageIndexData.url = pageIndexData.url || entry.loc;
        orderedResults[index] = pageIndexData;
        pagesMap.set(entry.loc, pageIndexData);
        if (pageIndexData.url !== entry.loc) {
          pagesMap.set(pageIndexData.url, pageIndexData);
        }
        // Prime pre-normalized search cache immediately upon fetch
        getNormalizedPageView(pageIndexData);
        updatedCount++;
      } else {
        failedCount++;
        if (cached) orderedResults[index] = cached;
      }
    },
    4
  );

  const freshPages = orderedResults.filter(Boolean);

  // Prune pages removed from sitemap
  for (const key of Array.from(pagesMap.keys())) {
    if (!activeCanonicalUrls.has(canonicalizeUrlKey(key))) {
      pagesMap.delete(key);
    }
  }

  await db.savePagesAndRebuildInverted(freshPages, { replaceAll: true });
  const allFailed =
    entriesToFetch.length > 0 &&
    updatedCount === 0 &&
    skippedCount === 0 &&
    failedCount === sitemapEntries.length;
  const now = Date.now();
  const effectiveLastSync = allFailed ? prevMeta?.lastSync || 0 : now;

  await db.setMeta({
    key: "sync_state",
    lastSync: effectiveLastSync,
    sitemapUrl,
    indexFolder: normalizedIndexFolder,
    indexSuffix: normalizedIndexSuffix,
    pagesCount: freshPages.length,
    lastUpdatedCount: updatedCount,
    lastSkippedCount: skippedCount,
    lastFailedCount: failedCount,
  });

  return {
    total: freshPages.length,
    updated: updatedCount,
    skipped: skippedCount,
    failed: failedCount,
    timestamp: effectiveLastSync,
    syncFailed: allFailed,
    empty: false,
  };
}

export function extractSnippet(page, queryWords, queryTokens = [], fallbackLang = "en") {
  const pageLang = page.lang || fallbackLang;
  const baseLang = String(pageLang).split("-")[0].toLowerCase();
  const stemsSet = new Set(queryTokens.map((t) => t.stem));
  const pageStemsSet = new Set(queryWords.map((qw) => stemWesternEuropean(qw, baseLang)));
  const wordsSet = new Set(queryWords);

  if (page.sections && page.sections.length > 0) {
    for (const sec of page.sections) {
      const text = sec.text || "";
      const words = text.split(/\s+/);
      for (let i = 0; i < words.length; i++) {
        const clean = normalizeText(words[i]);
        const stem = stemWesternEuropean(clean, baseLang);

        const matches =
          wordsSet.has(clean) ||
          stemsSet.has(stem) ||
          pageStemsSet.has(stem) ||
          queryWords.some((qw) => clean.startsWith(qw) || clean.includes(qw));

        if (matches) {
          const start = Math.max(0, i - 8);
          const end = Math.min(words.length, i + 14);
          const snippetText = words.slice(start, end).join(" ");
          return {
            text: (start > 0 ? "... " : "") + snippetText + (end < words.length ? " ..." : ""),
            anchor: sec.anchor || "",
          };
        }
      }
    }
  }

  return {
    text: page.description || "",
    anchor: "",
  };
}

export function highlightMatches(text, queryWords, queryTokens = [], lang = "en") {
  if (!text) return "";
  const baseLang = String(lang || "en").split("-")[0].toLowerCase();
  const stems = new Set([
    ...queryTokens.map((t) => t.stem),
    ...queryWords.map((qw) => stemWesternEuropean(qw, baseLang)),
  ]);
  const words = String(text).split(/(\s+|[.,;!?()[\]{}])/);

  return words
    .map((chunk) => {
      const escaped = escapeHtml(chunk);
      const clean = normalizeText(chunk);
      if (!clean) return escaped;

      const stem = stemWesternEuropean(clean, baseLang);
      const isMatch =
        stems.has(stem) ||
        queryWords.some((qw) => clean.startsWith(qw) || clean.includes(qw));

      if (isMatch) {
        return `<mark class="pms-mark">${escaped}</mark>`;
      }
      return escaped;
    })
    .join("");
}

/**
 * Searches IndexedDB postings and pre-normalized in-memory pages.
 * Supports optional AbortSignal for cancelling stale in-flight queries.
 */
export async function searchIndex({
  db,
  pagesMap,
  query,
  lang = "en",
  limit = 8,
  signal = null,
}) {
  throwIfAborted(signal);

  if (!query || !query.trim()) {
    return { results: [], queryWords: [], queryTokens: [] };
  }

  const rawQuery = query.trim();
  const queryWords = rawQuery
    .toLowerCase()
    .split(/\s+/)
    .map(normalizeText)
    .filter((w) => w.length >= 1);

  if (queryWords.length === 0) {
    return { results: [], queryWords: [], queryTokens: [] };
  }

  const queryTokens = tokenize(rawQuery, lang);
  const stems = queryTokens.map((t) => t.stem);
  const prefixes = queryWords;

  const postingsList = await db.searchPostings(stems, prefixes);
  throwIfAborted(signal);

  const canonicalLookup = buildCanonicalPagesLookup(pagesMap);
  const scores = new Map();

  postingsList.forEach((entry) => {
    const stem = entry.stem;
    const isExact = stems.includes(stem);
    const weightMult = isExact ? 1.0 : 0.7;

    (entry.postings || []).forEach((p) => {
      const canonicalKey = p.canonicalUrl || canonicalizeUrlKey(p.url);
      let score = Math.min(p.tf || 1, 20) * weightMult;
      if (p.headings && p.headings.length > 0) score += 6.0;

      const prev = scores.get(canonicalKey) || 0;
      scores.set(canonicalKey, prev + score);
    });
  });

  for (const [canonicalUrl, page] of canonicalLookup.entries()) {
    throwIfAborted(signal);
    const norm = getNormalizedPageView(page);

    let pageBoost = 0;

    for (const qw of queryWords) {
      if (norm.title.includes(qw)) {
        pageBoost += 25;
        if (norm.title.split(/\s+/).some((w) => w.startsWith(qw))) {
          pageBoost += 15;
        }
      }
      if (norm.url.includes(qw)) pageBoost += 15;
      if (norm.desc.includes(qw)) pageBoost += 10;

      if (norm.sections.length > 0) {
        let bestSectionBoost = 0;
        for (const sec of norm.sections) {
          if (sec.heading.includes(qw)) {
            bestSectionBoost = Math.max(bestSectionBoost, 20);
          } else if (sec.text.includes(qw)) {
            bestSectionBoost = Math.max(bestSectionBoost, 8);
          }
        }
        pageBoost += bestSectionBoost;
      }
    }

    if (pageBoost > 0) {
      const prev = scores.get(canonicalUrl) || 0;
      scores.set(canonicalUrl, prev + pageBoost);
    }
  }

  const results = [];
  for (const [canonicalUrl, score] of scores.entries()) {
    const page = canonicalLookup.get(canonicalUrl) || pagesMap.get(canonicalUrl);
    if (page && score > 0) {
      const pageLang = page.lang || lang;
      const snippet = extractSnippet(page, queryWords, queryTokens, lang);
      results.push({
        url: page.url,
        title: page.title || page.url,
        description: page.description || "",
        lang: pageLang,
        score,
        snippet,
        sections: page.sections || [],
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return {
    results: results.slice(0, limit),
    queryWords,
    queryTokens,
  };
}
