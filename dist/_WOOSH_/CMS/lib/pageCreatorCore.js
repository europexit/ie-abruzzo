/**
 * @file pageCreatorCore.js
 * @module woosh/cms/lib/pageCreatorCore
 * @description Pure path-resolution, `link[rel="up"]` calculation, and cloned-document
 * metadata patching utilities for the WOOSH CMS "New Page" workflow.
 * Zero external runtime dependencies; runs in both browser ESM and Node.js tests.
 * @license AGPL-3.0-only
 */

import { mergeBreadcrumbListIntoJsonLd } from "./breadcrumbJsonLd.js";

const BLOCKED_SEGMENTS = new Set([".git", "node_modules", ".playwright-cli"]);

/**
 * Normalizes a site pathname into a rooted path without query/hash.
 * Ensures directory URLs (`/`, `/docs/`) map to `.../index.html` when needed.
 *
 * @param {string} [rawPathname="/"]
 * @returns {string}
 */
export function normalizeCurrentPagePath(rawPathname = "/") {
  const clean = String(rawPathname || "/").split("?")[0].split("#")[0].trim();
  if (!clean || clean === "/") return "/index.html";
  const rooted = clean.startsWith("/") ? clean : "/" + clean;
  if (rooted.endsWith("/")) return rooted + "index.html";
  return rooted;
}

/**
 * Returns the parent directory of a rooted site path, always ending with `/`.
 *
 * @param {string} rootedPath
 * @returns {string}
 */
export function getParentDir(rootedPath) {
  const clean = String(rootedPath || "/").split("?")[0].split("#")[0];
  const idx = clean.lastIndexOf("/");
  if (idx <= 0) return "/";
  return clean.slice(0, idx + 1);
}

/**
 * Computes the default path/filename for a newly cloned page:
 * current path minus extension plus `"_copy"`.
 *
 * Examples:
 * - `"/_WOOSH_/site/news.html"` -> `"/_WOOSH_/site/news_copy"`
 * - `"/"` -> `"/index_copy"`
 * - `"/docs/"` -> `"/docs/index_copy"`
 * - `"/about"` -> `"/about_copy"`
 *
 * @param {string} [currentPathname="/"]
 * @returns {string}
 */
export function computeDefaultNewPagePath(currentPathname = "/") {
  const norm = normalizeCurrentPagePath(currentPathname);
  const lastSlash = norm.lastIndexOf("/");
  const dir = norm.slice(0, lastSlash + 1);
  const filename = norm.slice(lastSlash + 1) || "index.html";
  const withoutExt = filename.replace(/\.[^./]+$/, "");
  return `${dir}${withoutExt}_copy`;
}

/**
 * Checks whether a filename segment already has an alphabetic file extension
 * (e.g. `.html`, `.htm`, `.xhtml`, `.xml`), while ignoring version numbers like `v1.2_copy`.
 *
 * @param {string} filename
 * @returns {boolean}
 */
export function hasFileExtension(filename) {
  const name = String(filename || "").trim();
  return /\.[a-zA-Z][a-zA-Z0-9]{0,9}$/.test(name);
}

/**
 * Validates and resolves the user-entered path/filename for a new page.
 * If the filename has no extension, `.html` is appended automatically.
 *
 * @param {string} rawInput
 * @param {string} [currentPathname="/"]
 * @returns {{ ok: boolean, targetPath?: string, siteRelPath?: string, filename?: string, error?: string }}
 */
export function resolveNewPageTargetPath(rawInput, currentPathname = "/") {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    return { ok: false, error: "Please enter a path or filename." };
  }

  if (trimmed.includes("\\") || /[\x00-\x1f]/.test(trimmed)) {
    return { ok: false, error: "Path contains invalid characters." };
  }

  if (trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, error: "Path cannot contain query strings (?) or hashes (#)." };
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("//") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("mailto:") ||
    lower.startsWith("tel:")
  ) {
    return { ok: false, error: "Only local site paths are allowed." };
  }

  const currentNorm = normalizeCurrentPagePath(currentPathname);
  const isRooted = trimmed.startsWith("/");
  const endsWithSlash = trimmed.endsWith("/");

  if (trimmed === "/") {
    return { ok: false, error: 'Please enter a filename (cannot overwrite site root "/").' };
  }

  const baseSegments = isRooted
    ? []
    : getParentDir(currentNorm).split("/").filter(Boolean);

  const inputSegments = trimmed.split("/").filter(Boolean);
  for (const seg of inputSegments) {
    if (seg === ".") continue;
    if (seg === "..") {
      if (baseSegments.length === 0) {
        return { ok: false, error: "Path cannot traverse above the site root." };
      }
      baseSegments.pop();
      continue;
    }
    if (BLOCKED_SEGMENTS.has(seg) || seg.startsWith(".")) {
      return { ok: false, error: `Restricted or hidden path segment: "${seg}"` };
    }
    baseSegments.push(seg);
  }

  if (baseSegments.length === 0) {
    return { ok: false, error: 'Please enter a filename (cannot overwrite site root "/").' };
  }

  if (endsWithSlash) {
    baseSegments.push("index.html");
  } else {
    let last = baseSegments[baseSegments.length - 1];
    if (last.endsWith(".")) {
      last = last.replace(/\.+$/, "");
      if (!last) {
        return { ok: false, error: "Invalid filename." };
      }
    }
    if (!hasFileExtension(last)) {
      last = `${last}.html`;
    }
    baseSegments[baseSegments.length - 1] = last;
  }

  const siteRelPath = baseSegments.join("/");
  const targetPath = "/" + siteRelPath;

  if (targetPath === currentNorm) {
    return {
      ok: false,
      error: "Target path matches the current page. Choose a different path or use Persist.",
    };
  }

  return {
    ok: true,
    targetPath,
    siteRelPath,
    filename: baseSegments[baseSegments.length - 1],
  };
}

/**
 * Resolves a relative href against a rooted current page path into a rooted path.
 *
 * @param {string} basePath
 * @param {string} href
 * @returns {string}
 */
function resolveRootedHref(basePath, href) {
  if (!href) return "";
  if (href.startsWith("/") || /^https?:\/\//i.test(href)) return href;
  const parts = getParentDir(normalizeCurrentPagePath(basePath)).split("/").filter(Boolean);
  for (const seg of href.split("/").filter(Boolean)) {
    if (seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.length === 0 ? "/" : "/" + parts.join("/");
}

/**
 * Computes the `<link rel="up">` href, title, and any user-facing warning
 * for the selected mode (`"sibling"`, `"child"`, or `"none"`).
 *
 * @param {Object} params
 * @param {"sibling"|"child"|"none"} params.relUpMode
 * @param {string} [params.currentPathname="/"]
 * @param {string} [params.currentUpHref=""]
 * @param {string} [params.currentUpTitle=""]
 * @param {string} [params.currentTitle=""]
 * @param {string} [params.targetPath=""]
 * @returns {{ href: string, title: string, removeExisting: boolean, warning: string|null }}
 */
export function resolveRelUpForNewPage({
  relUpMode = "sibling",
  currentPathname = "/",
  currentUpHref = "",
  currentUpTitle = "",
  currentTitle = "",
  targetPath = "",
} = {}) {
  if (relUpMode === "none") {
    return {
      href: "",
      title: "",
      removeExisting: true,
      warning:
        'No <link rel="up"> will be set. Remember to set it manually (via Meta or Source Studio) so breadcrumbs and sitemaps know its parent.',
    };
  }

  if (relUpMode === "child") {
    const cleanCurrent = String(currentPathname || "/").split("?")[0].split("#")[0].trim() || "/";
    const normCurrent = normalizeCurrentPagePath(cleanCurrent);
    const childHref = normCurrent === "/index.html" ? "/" : normCurrent;
    return {
      href: childHref,
      title: String(currentTitle || "").trim(),
      removeExisting: false,
      warning: null,
    };
  }

  // Default: "sibling" (same as current page)
  const rawUp = String(currentUpHref || "").trim();
  if (!rawUp) {
    return {
      href: "",
      title: "",
      removeExisting: true,
      warning:
        'Current page has no <link rel="up">, so none will be set on the new page. You can set it manually later.',
    };
  }

  const currentDir = getParentDir(normalizeCurrentPagePath(currentPathname));
  const targetDir = targetPath ? getParentDir(targetPath) : currentDir;
  const resolvedHref =
    currentDir !== targetDir && !rawUp.startsWith("/") && !/^https?:\/\//i.test(rawUp)
      ? resolveRootedHref(currentPathname, rawUp)
      : rawUp;

  return {
    href: resolvedHref,
    title: String(currentUpTitle || "").trim(),
    removeExisting: false,
    warning: null,
  };
}

/**
 * Rewrites a URL string's pathname to `targetPath` while preserving origin if absolute.
 * Returns `""` if input is empty.
 *
 * @param {string} rawUrl
 * @param {string} targetPath
 * @returns {string}
 */
export function rewriteUrlPathname(rawUrl, targetPath) {
  const val = String(rawUrl || "").trim();
  if (!val) return "";
  if (/^https?:\/\//i.test(val)) {
    try {
      const u = new URL(val);
      u.pathname = targetPath;
      return u.toString();
    } catch {
      return targetPath;
    }
  }
  return targetPath;
}

/**
 * Mutates a parsed HTML Document (`doc`) in-place for a newly created page:
 * - Sets `<meta name="woosh-status" content="draft|published">` (defaults to `"draft"`)
 * - Applies or removes `<link rel="up">` (including `title` cleanup and deduplication)
 * - Updates self-referencing canonical, Open Graph, Twitter URL, and JSON-LD URLs to `targetPath`
 *
 * @param {Document} doc
 * @param {Object} opts
 * @param {string} opts.targetPath
 * @param {string} [opts.relUpHref=""]
 * @param {string} [opts.relUpTitle=""]
 * @param {Array<Object>|null} [opts.breadcrumbItems=null]
 * @param {"draft"|"published"} [opts.status="draft"]
 * @returns {Document}
 */
export function applyNewPageMetadataToDoc(
  doc,
  { targetPath, relUpHref = "", relUpTitle = "", breadcrumbItems = null, status = "draft" }
) {
  if (!doc || !doc.head) return doc;

  const normalizedStatus =
    String(status || "").trim().toLowerCase() === "published" ? "published" : "draft";

  // 1. Page status meta (draft or published)
  let statusMeta = doc.head.querySelector('meta[name="woosh-status"]');
  if (!statusMeta) {
    statusMeta = doc.createElement("meta");
    statusMeta.setAttribute("name", "woosh-status");
    doc.head.appendChild(statusMeta);
  }
  statusMeta.setAttribute("content", normalizedStatus);

  // 2. link[rel="up"] (update first & deduplicate, or remove all if empty)
  const existingUps = Array.from(doc.head.querySelectorAll('link[rel~="up"]'));
  if (relUpHref) {
    const upLink = existingUps[0] || doc.createElement("link");
    upLink.setAttribute("rel", "up");
    upLink.setAttribute("href", relUpHref);
    if (relUpTitle) {
      upLink.setAttribute("title", relUpTitle);
    } else {
      upLink.removeAttribute("title");
    }
    if (!upLink.parentNode) {
      doc.head.appendChild(upLink);
    }
    for (let i = 1; i < existingUps.length; i++) {
      existingUps[i].remove();
    }
  } else {
    existingUps.forEach((el) => el.remove());
  }

  // 3. Rewrite canonical / og:url / twitter:url if non-empty so copy doesn't masquerade as source
  let resolvedCanonicalUrl = "";
  const canonical = doc.head.querySelector('link[rel="canonical"]');
  if (canonical) {
    const cur = canonical.getAttribute("href");
    if (cur && cur.trim()) {
      resolvedCanonicalUrl = rewriteUrlPathname(cur, targetPath);
      canonical.setAttribute("href", resolvedCanonicalUrl);
    }
  }

  const urlMetas = doc.head.querySelectorAll(
    'meta[property="og:url"], meta[name="twitter:url"], meta[property="twitter:url"]'
  );
  urlMetas.forEach((m) => {
    const cur = m.getAttribute("content");
    if (cur && cur.trim()) {
      m.setAttribute("content", rewriteUrlPathname(cur, targetPath));
    }
  });

  // 4. Update page-level JSON-LD self-URLs when present
  const ldScripts = Array.from(
    doc.head.querySelectorAll('script[type="application/ld+json"]:not(#woosh-global-jsonld)')
  );
  const pageUrlForBreadcrumb = resolvedCanonicalUrl || targetPath;

  const isType = (node, name) => {
    const t = node?.["@type"];
    return Array.isArray(t) ? t.includes(name) : t === name;
  };

  let mergedBreadcrumbs = false;
  ldScripts.forEach((scriptEl) => {
    const raw = (scriptEl.textContent || "").trim();
    if (!raw) return;
    try {
      let parsed = JSON.parse(raw);
      const patchNode = (node) => {
        if (!node || typeof node !== "object") return;
        if (typeof node.url === "string" && node.url.trim()) {
          node.url = rewriteUrlPathname(node.url, targetPath);
        }
        if (typeof node.mainEntityOfPage === "string" && node.mainEntityOfPage.trim()) {
          node.mainEntityOfPage = rewriteUrlPathname(node.mainEntityOfPage, targetPath);
        }
        if (typeof node["@id"] === "string" && node["@id"].includes("#")) {
          const [basePart, hashPart] = node["@id"].split("#");
          if (basePart && !basePart.endsWith("/") && hashPart !== "website" && hashPart !== "organization") {
            node["@id"] = `${rewriteUrlPathname(basePart, targetPath)}#${hashPart}`;
          }
        }
        if (node.breadcrumb && typeof node.breadcrumb === "object" && typeof node.breadcrumb["@id"] === "string") {
          node.breadcrumb["@id"] = `${pageUrlForBreadcrumb}#breadcrumb`;
        }
      };

      if (Array.isArray(parsed["@graph"])) {
        parsed["@graph"].forEach((node) => {
          if (node && !isType(node, "WebSite") && !isType(node, "Organization")) {
            patchNode(node);
          }
        });
      } else {
        patchNode(parsed);
      }

      if (Array.isArray(breadcrumbItems) && !mergedBreadcrumbs) {
        parsed = mergeBreadcrumbListIntoJsonLd(parsed, breadcrumbItems, pageUrlForBreadcrumb);
        mergedBreadcrumbs = true;
      }

      scriptEl.textContent = "\n" + JSON.stringify(parsed, null, 2) + "\n";
    } catch {
      // Preserve malformed custom JSON-LD untouched rather than failing page creation
    }
  });

  if (Array.isArray(breadcrumbItems) && breadcrumbItems.length > 0 && !mergedBreadcrumbs) {
    const scriptEl = doc.createElement("script");
    scriptEl.setAttribute("type", "application/ld+json");
    scriptEl.id = "woosh-jsonld-graph";
    const graphObj = mergeBreadcrumbListIntoJsonLd(
      { "@context": "https://schema.org", "@graph": [] },
      breadcrumbItems,
      pageUrlForBreadcrumb
    );
    scriptEl.textContent = "\n" + JSON.stringify(graphObj, null, 2) + "\n";
    doc.head.appendChild(scriptEl);
  }

  return doc;
}
