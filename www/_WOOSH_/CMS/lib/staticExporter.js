/**
 * @file staticExporter.js
 * @module woosh/cms/lib/staticExporter
 * @description Admin Bulk Static Export engine for WOOSH CMS.
 * Reads active pages from resolved `sitemap.html`, hydrates each page inside an
 * isolated same-origin hidden `<iframe>` with `Orig` disabled, strips all CMS
 * runtime artifacts (`cleanCmsArtifacts`), and exports static output to user-selected
 * Persist Targets (Master Directory in-place or subfolder, OPFS, SW Cache, or downloads).
 * In subfolder mode, outputs exported HTML pages plus `sitemap.xml` and `feed.xml` only.
 * @license AGPL-3.0-only
 */

import { STATIC_EXPORT_WINDOW_NAME } from "../../lib/engine.js";
import {
  DEFAULT_SITEMAP_PATH,
  loadSiteConfig,
  resolveConfiguredSystemFolder,
} from "../../lib/siteConfigStore.js";
import {
  parseSitemapEntries,
  buildSitemapXmlFromMap,
  buildAtomFeedFromMap,
  isSystemFolderPath,
  normalizeSitemapPath,
} from "../../lib/sitemap-generator.js";
import { cleanCmsArtifacts } from "./serializer.js";
import {
  getSitemapPathCandidates,
  normalizeSitePagePath,
  resolveSameSiteLink,
  IGNORED_DIR_NAMES,
} from "./sourceStudioCore.js";
import { getStoredDirHandle, verifyDirPermission } from "../../lib/dirStore.js";
import { writeFileToDir, readFileFromDir, downloadAsBlob } from "../../lib/fileIO.js";
import {
  writeToOpfs,
  writeToSwCache,
  readLocalPersistedText,
  probeOpfsSupport,
  guessContentTypeForPath,
  sanitizeArbitraryStoragePath,
  syncServiceWorkerWithPrefs,
} from "../../lib/persistStore.js";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createAbortError(message = "Static export was canceled.") {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * Validates and normalizes the target subfolder name used for subfolder static exports.
 * Rejects empty strings, traversal segments, backslashes, control chars, and dot-directories.
 *
 * @param {string} rawFolder
 * @returns {{ ok: boolean, subfolder?: string, error?: string }}
 */
export function sanitizeExportSubfolderName(rawFolder) {
  const raw = String(rawFolder ?? "").trim();
  if (!raw) {
    return { ok: false, error: "Subfolder name is required (e.g. static-export)." };
  }
  if (raw.includes("\\") || /[\x00-\x1f]/.test(raw)) {
    return { ok: false, error: "Subfolder name contains invalid characters." };
  }

  const clean = raw.replace(/^\/+|\/+$/g, "");
  if (!clean) {
    return { ok: false, error: "Subfolder cannot be the root '/' folder; choose In-Place mode instead." };
  }

  const segments = clean.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { ok: false, error: "Subfolder name is required." };
  }

  for (const seg of segments) {
    if (
      seg === "." ||
      seg === ".." ||
      seg.startsWith(".") ||
      IGNORED_DIR_NAMES.has(seg)
    ) {
      return { ok: false, error: `Unsafe subfolder segment: "${seg}"` };
    }
  }

  return {
    ok: true,
    subfolder: segments.join("/"),
  };
}

/**
 * Computes the destination site-relative file path for an exported file
 * under either `"in-place"` or `"subfolder"` mode.
 *
 * @param {string} siteRelPath
 * @param {{ mode?: "subfolder"|"in-place", subfolder?: string }} [opts]
 * @returns {string}
 */
export function resolveExportTargetPath(siteRelPath, { mode = "subfolder", subfolder = "static-export" } = {}) {
  const cleanRel = String(siteRelPath || "index.html").replace(/^\/+/, "") || "index.html";
  if (mode !== "subfolder") return cleanRel;
  const subCheck = sanitizeExportSubfolderName(subfolder);
  if (!subCheck.ok) {
    throw new Error(subCheck.error || "Invalid export subfolder.");
  }
  return `${subCheck.subfolder}/${cleanRel}`;
}

/**
 * Builds clean filename for browser download exports so nested `index.html` pages
 * do not overwrite or collide ambiguously in Downloads.
 *
 * @param {string} outRelPath
 * @returns {string}
 */
export function formatExportDownloadFilename(outRelPath) {
  const clean = String(outRelPath || "index.html").replace(/^\/+/, "");
  if (!clean.includes("/")) return clean;
  return clean.replace(/\//g, "__");
}

/**
 * Generates clean `sitemap.xml` and `feed.xml` artifacts (and only those metadata files)
 * for subfolder static exports from the successfully exported pages.
 *
 * @param {Array<Object>} exportedEntries
 * @param {Object|null} [config=null]
 * @param {{ mode?: "subfolder"|"in-place", subfolder?: string }} [opts]
 * @returns {Array<{ relPath: string, outPath: string, content: string, contentType: string }>}
 */
export function buildSubfolderMetadataFiles(exportedEntries = [], config = null, opts = {}) {
  const { mode = "subfolder", subfolder = "static-export" } = opts;
  if (mode !== "subfolder" || !Array.isArray(exportedEntries) || exportedEntries.length === 0) {
    return [];
  }

  const effectiveConfig = {
    name: {
      title: config?.name?.title || "Static Site",
      description: config?.name?.description || "",
    },
    systemFolder: resolveConfiguredSystemFolder(config),
    baseUrl: config?.baseUrl || "",
    domain: config?.domain || "",
    sitemapXml: {
      path: config?.sitemapXml?.path || "sitemap.xml",
      autoGenerate: true,
    },
    atom: {
      path: config?.atom?.path || "feed.xml",
      autoGenerate: true,
    },
  };

  const entryMap = new Map();
  for (const item of exportedEntries) {
    if (!item?.loc) continue;
    entryMap.set(item.loc, {
      loc: item.loc,
      title: item.title || item.loc,
      description: item.description || "",
      lastmod: item.lastmod || new Date().toISOString(),
      changefreq: item.changefreq || "weekly",
      priority: item.priority ?? 0.8,
      isDraft: false,
    });
  }

  const rawXmlRel = sanitizeArbitraryStoragePath(effectiveConfig.sitemapXml.path).relPath || "sitemap.xml";
  const rawAtomRel = sanitizeArbitraryStoragePath(effectiveConfig.atom.path).relPath || "feed.xml";

  const xmlContent = buildSitemapXmlFromMap(entryMap, effectiveConfig, []);
  const feedContent = buildAtomFeedFromMap(entryMap, effectiveConfig);

  return [
    {
      relPath: rawXmlRel,
      outPath: resolveExportTargetPath(rawXmlRel, { mode: "subfolder", subfolder }),
      content: xmlContent,
      contentType: "application/xml",
    },
    {
      relPath: rawAtomRel,
      outPath: resolveExportTargetPath(rawAtomRel, { mode: "subfolder", subfolder }),
      content: feedContent,
      contentType: "application/atom+xml",
    },
  ];
}

/**
 * Discovers active, exportable website pages from the resolved `sitemap.html`
 * (checking custom configured sitemap path, website root `/sitemap.html`, and the configured system folder).
 *
 * @param {Object|null} [configOverride=null]
 * @returns {Promise<{ pages: Array<Object>, sourcePath: string, config: Object }>}
 */
export async function loadExportableSitemapPages(configOverride = null) {
  const defaultSysFolder = resolveConfiguredSystemFolder();
  const config = configOverride || (await loadSiteConfig().catch(() => null)) || {
    name: { title: "WOOSH CMS", description: "" },
    systemFolder: defaultSysFolder,
    sitemap: { path: DEFAULT_SITEMAP_PATH },
    sitemapXml: { path: "sitemap.xml" },
    atom: { path: "feed.xml" },
  };

  const sysFolder = resolveConfiguredSystemFolder(config);
  const candidates = getSitemapPathCandidates(config);
  const configuredNorm = config?.sitemap?.path
    ? candidates[0]
    : null;

  let dirHandle = null;
  try {
    const h = await getStoredDirHandle();
    if (h && (await verifyDirPermission(h, false))) {
      dirHandle = h;
    }
  } catch {}

  let chosenSource = candidates[0] || DEFAULT_SITEMAP_PATH;
  let activeEntries = [];

  for (const candPath of candidates) {
    let html = await readLocalPersistedText(candPath).catch(() => null);
    if (typeof html !== "string" && dirHandle) {
      html = await readFileFromDir(dirHandle, candPath.replace(/^\/+/, "")).catch(() => null);
    }
    if (typeof html !== "string" && typeof fetch === "function") {
      try {
        const res = await fetch(candPath, { cache: "no-store" });
        if (res.ok) html = await res.text();
      } catch {}
    }

    if (typeof html === "string" && html.trim()) {
      const parsed = parseSitemapEntries(html, sysFolder);
      const list = Array.isArray(parsed?.active) ? parsed.active : [];
      if (list.length > 0 || (configuredNorm && candPath === configuredNorm)) {
        chosenSource = candPath;
        activeEntries = list;
        break;
      }
    }
  }

  const deduped = [];
  const seen = new Set();

  for (const entry of activeEntries) {
    if (!entry?.loc || entry.isDraft) continue;
    const resolved = resolveSameSiteLink(entry.loc, "/");
    if (!resolved.ok) continue;
    const normPath = normalizeSitePagePath(resolved.path);
    if (isSystemFolderPath(normPath, sysFolder)) continue;
    if (seen.has(normPath)) continue;
    seen.add(normPath);

    deduped.push({
      loc: normPath,
      urlPath: normalizeSitemapPath(normPath),
      siteRelPath: normPath.replace(/^\/+/, "") || "index.html",
      title: String(entry.title || "").trim() || normPath.split("/").pop() || "Page",
      description: String(entry.description || "").trim(),
      lastmod: entry.lastmod || new Date().toISOString(),
      changefreq: entry.changefreq || "weekly",
      priority: Number.isFinite(entry.priority) ? entry.priority : 0.8,
    });
  }

  return {
    pages: deduped,
    sourcePath: chosenSource,
    config,
  };
}

/**
 * Strips CMS authoring artifacts from a hydrated DOM root element and emits clean
 * standalone static HTML (`<!DOCTYPE html>...`).
 *
 * @param {HTMLElement} docElement
 * @returns {string}
 */
export function serializeHydratedStaticDocument(docElement) {
  const rootClone = docElement.cloneNode(true);
  cleanCmsArtifacts(rootClone);

  rootClone.querySelectorAll("[contenteditable]").forEach((el) => {
    el.removeAttribute("contenteditable");
  });
  rootClone.querySelectorAll("style[data-woosh-live-css]").forEach((el) => el.remove());

  return "<!DOCTYPE html>\n" + rootClone.outerHTML;
}

async function waitForIframeHydration(doc, win, { maxWaitMs = 4500, settleMs = 160, signal = null } = {}) {
  const startedAt = Date.now();
  const iconWaitDeadline = startedAt + Math.min(1200, maxWaitMs);

  while (Date.now() - startedAt < maxWaitMs) {
    if (signal?.aborted) throw createAbortError();

    const pendingIncludes = Array.from(doc.querySelectorAll("include-html[src]")).some(
      (el) => !el._loaded
    );
    const pendingIndexers = doc.querySelectorAll(".indexer-loading").length > 0;
    const pendingIcons =
      Date.now() < iconWaitDeadline &&
      doc.querySelectorAll("svg-icon[src]").length > 0;

    if (!pendingIncludes && !pendingIndexers && !pendingIcons) {
      break;
    }
    await delay(40);
  }

  if (signal?.aborted) throw createAbortError();
  await delay(settleMs);
  if (signal?.aborted) throw createAbortError();

  if (win && typeof win.requestAnimationFrame === "function") {
    await new Promise((resolve) => {
      try {
        win.requestAnimationFrame(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}

/**
 * Loads a single site page inside a hidden same-origin `<iframe>` with `Orig` disabled
 * and Edit Mode suppressed, waits for dynamic Web Components (`<include-html>`,
 * indexers, breadcrumbs, menus, icons) to hydrate, strips CMS artifacts, and returns
 * the rendered static HTML string.
 *
 * @param {string} pagePath
 * @param {{ timeoutMs?: number, settleMs?: number, signal?: AbortSignal|null }} [opts]
 * @returns {Promise<{ html: string, title: string, description: string, durationMs: number }>}
 */
export async function renderPageStaticViaIframe(
  pagePath,
  { timeoutMs = 12000, settleMs = 160, signal = null } = {}
) {
  if (typeof document === "undefined") {
    throw new Error("Hidden iframe static rendering requires a browser DOM.");
  }
  if (signal?.aborted) throw createAbortError();

  const startedAt = Date.now();
  const targetUrl = pagePath.startsWith("/") ? pagePath : `/${pagePath}`;

  const iframe = document.createElement("iframe");
  iframe.name = STATIC_EXPORT_WINDOW_NAME;
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("data-woosh-artifact", "true");
  iframe.tabIndex = -1;
  iframe.style.cssText =
    "position:fixed;left:-99999px;top:-99999px;width:1280px;height:800px;opacity:0;pointer-events:none;border:0;";

  try {
    await new Promise((resolve, reject) => {
      let finished = false;
      let timer = null;

      const cleanupListeners = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        iframe.removeEventListener("load", onLoad);
        iframe.removeEventListener("error", onError);
        signal?.removeEventListener("abort", onAbort);
      };

      const onLoad = () => {
        if (finished) return;
        finished = true;
        cleanupListeners();
        resolve();
      };

      const onError = () => {
        if (finished) return;
        finished = true;
        cleanupListeners();
        reject(new Error(`Failed to load ${targetUrl} inside hidden iframe.`));
      };

      const onAbort = () => {
        if (finished) return;
        finished = true;
        cleanupListeners();
        reject(createAbortError());
      };

      timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanupListeners();
        reject(new Error(`Timed out after ${timeoutMs}ms loading ${targetUrl}.`));
      }, timeoutMs);

      signal?.addEventListener("abort", onAbort, { once: true });
      iframe.addEventListener("load", onLoad, { once: true });
      iframe.addEventListener("error", onError, { once: true });

      document.body.appendChild(iframe);
      iframe.src = targetUrl;
    });

    if (signal?.aborted) throw createAbortError();

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument;
    if (!doc || !doc.documentElement) {
      throw new Error(`Unable to access rendered DOM for ${targetUrl}.`);
    }

    doc.documentElement.setAttribute("data-woosh-orig", "false");

    await waitForIframeHydration(doc, win, {
      maxWaitMs: Math.min(5000, Math.max(1500, timeoutMs - (Date.now() - startedAt))),
      settleMs,
      signal,
    });

    const renderedTitle = (doc.title || "").trim();
    const renderedDesc = (
      doc.head?.querySelector('meta[name="description"]')?.getAttribute("content") || ""
    ).trim();

    const html = serializeHydratedStaticDocument(doc.documentElement);

    return {
      html,
      title: renderedTitle,
      description: renderedDesc,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    try {
      iframe.src = "about:blank";
    } catch {}
    iframe.remove();
  }
}

async function writeExportArtifact({
  outPath,
  content,
  contentType,
  targets,
  dirHandle,
  downloadDelayMs = 140,
}) {
  const writtenTargets = [];

  if (targets.masterDir && dirHandle) {
    await writeFileToDir(dirHandle, outPath, content);
    writtenTargets.push("masterDir");
  }

  if (targets.opfs) {
    await writeToOpfs(outPath, content);
    writtenTargets.push("opfs");
  }

  if (targets.swCache) {
    await writeToSwCache(outPath, content);
    writtenTargets.push("swCache");
  }

  if (targets.download) {
    const dlName = formatExportDownloadFilename(outPath);
    const mime = (contentType || guessContentTypeForPath(outPath)).split(";")[0];
    downloadAsBlob(content, dlName, mime);
    writtenTargets.push("download");
    if (downloadDelayMs > 0) {
      await delay(downloadDelayMs);
    }
  }

  return writtenTargets;
}

/**
 * Executes bulk static export across all active website pages found in `sitemap.html`.
 *
 * @param {Object} [options={}]
 * @param {"subfolder"|"in-place"} [options.mode="subfolder"]
 * @param {string} [options.subfolder="static-export"]
 * @param {{ masterDir?: boolean, opfs?: boolean, swCache?: boolean, download?: boolean }} [options.targets]
 * @param {AbortSignal|null} [options.signal=null]
 * @param {(event: Object) => void} [options.onProgress=null]
 * @param {Function} [options.renderPageFn] - Optional override for tests.
 * @param {Function} [options.loadSitemapFn] - Optional override for tests.
 * @param {Function} [options.writeArtifactFn] - Optional override for tests.
 * @returns {Promise<Object>}
 */
export async function runBulkStaticExport(options = {}) {
  const {
    mode = "subfolder",
    subfolder = "static-export",
    targets = { masterDir: true, opfs: false, swCache: false, download: false },
    signal = null,
    onProgress = null,
    renderPageFn = renderPageStaticViaIframe,
    loadSitemapFn = loadExportableSitemapPages,
    writeArtifactFn = null,
  } = options;

  const hasAnyTarget = Boolean(
    targets?.masterDir || targets?.opfs || targets?.swCache || targets?.download
  );
  if (!hasAnyTarget) {
    throw new Error("Select at least one export target before running static export.");
  }

  let cleanSubfolder = "";
  if (mode === "subfolder") {
    const check = sanitizeExportSubfolderName(subfolder);
    if (!check.ok) {
      throw new Error(check.error || "Invalid subfolder name.");
    }
    cleanSubfolder = check.subfolder;
  }

  const effectiveTargets = {
    masterDir: Boolean(targets.masterDir),
    opfs: Boolean(targets.opfs),
    swCache: Boolean(targets.swCache),
    download: Boolean(targets.download),
  };

  let dirHandle = null;
  if (effectiveTargets.masterDir && !writeArtifactFn) {
    dirHandle = await getStoredDirHandle();
    if (!dirHandle) {
      throw new Error("No Local Master Directory connected. Select a directory first.");
    }
    const granted = await verifyDirPermission(dirHandle, true);
    if (!granted) {
      throw new Error("Write permission for the Local Master Directory was denied.");
    }
  }

  let opfsFallbackWarning = null;
  if (effectiveTargets.opfs && !writeArtifactFn) {
    const opfsProbe = await probeOpfsSupport();
    if (!opfsProbe.supported) {
      effectiveTargets.opfs = false;
      effectiveTargets.swCache = true;
      opfsFallbackWarning = `OPFS unavailable (${opfsProbe.reason}); falling back to Service Worker Cache.`;
    }
  }

  const { pages, sourcePath, config } = await loadSitemapFn();
  if (!pages || pages.length === 0) {
    throw new Error(`No active website pages found in ${sourcePath}.`);
  }

  const results = [];
  const exportedEntries = [];
  const filesWritten = [];
  let canceled = false;

  const doWrite = async (artifact) => {
    if (writeArtifactFn) {
      return await writeArtifactFn({ ...artifact, targets: effectiveTargets, dirHandle });
    }
    return await writeExportArtifact({ ...artifact, targets: effectiveTargets, dirHandle });
  };

  for (let i = 0; i < pages.length; i++) {
    if (signal?.aborted) {
      canceled = true;
      break;
    }

    const page = pages[i];
    const outPath = resolveExportTargetPath(page.siteRelPath, {
      mode,
      subfolder: cleanSubfolder,
    });

    onProgress?.({
      phase: "rendering",
      index: i,
      total: pages.length,
      page,
      outPath,
    });

    try {
      const rendered = await renderPageFn(page.urlPath || page.loc, { signal });
      const writtenTargets = await doWrite({
        relPath: page.siteRelPath,
        outPath,
        content: rendered.html,
        contentType: "text/html",
      });

      filesWritten.push(outPath);
      const entry = {
        ...page,
        title: rendered.title || page.title,
        description: rendered.description || page.description,
      };
      exportedEntries.push(entry);

      const row = {
        loc: page.loc,
        outPath,
        status: "ok",
        durationMs: rendered.durationMs ?? 0,
        targets: writtenTargets,
      };
      results.push(row);

      onProgress?.({
        phase: "page-done",
        index: i + 1,
        total: pages.length,
        page: entry,
        row,
      });
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) {
        canceled = true;
        break;
      }
      const row = {
        loc: page.loc,
        outPath,
        status: "error",
        durationMs: 0,
        error: err?.message || String(err),
      };
      results.push(row);
      onProgress?.({
        phase: "page-error",
        index: i + 1,
        total: pages.length,
        page,
        row,
      });
    }
  }

  const xmlWritten = [];
  if (!canceled && mode === "subfolder" && exportedEntries.length > 0) {
    onProgress?.({
      phase: "writing-metadata",
      index: pages.length,
      total: pages.length,
    });

    const metaFiles = buildSubfolderMetadataFiles(exportedEntries, config, {
      mode: "subfolder",
      subfolder: cleanSubfolder,
    });

    for (const metaFile of metaFiles) {
      await doWrite(metaFile);
      filesWritten.push(metaFile.outPath);
      xmlWritten.push(metaFile.outPath);
    }
  }

  if ((effectiveTargets.opfs || effectiveTargets.swCache) && !writeArtifactFn) {
    try {
      await syncServiceWorkerWithPrefs();
    } catch {}
  }

  const exportedCount = results.filter((r) => r.status === "ok").length;
  const failedCount = results.filter((r) => r.status === "error").length;

  return {
    ok: !canceled && failedCount === 0,
    canceled,
    mode,
    subfolder: cleanSubfolder,
    sitemapSourcePath: sourcePath,
    totalPages: pages.length,
    exportedCount,
    failedCount,
    xmlWritten,
    filesWritten,
    targets: effectiveTargets,
    opfsFallbackWarning,
    results,
  };
}
