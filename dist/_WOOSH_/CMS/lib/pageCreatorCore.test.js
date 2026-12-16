import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeCurrentPagePath,
  computeDefaultNewPagePath,
  hasFileExtension,
  resolveNewPageTargetPath,
  resolveRelUpForNewPage,
  rewriteUrlPathname,
  applyNewPageMetadataToDoc,
} from "./pageCreatorCore.js";

function makeMockElement(tagName, doc) {
  const attrs = new Map();
  const el = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    parentNode: null,
    textContent: "",
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    remove() {
      const idx = doc._headChildren.indexOf(el);
      if (idx !== -1) doc._headChildren.splice(idx, 1);
      el.parentNode = null;
    },
  };
  return el;
}

function makeMockHeadDoc(initialNodes = []) {
  const doc = {
    _headChildren: [],
    head: {
      get children() {
        return doc._headChildren.filter((n) => n.nodeType === 1);
      },
      appendChild(node) {
        if (typeof node.remove === "function") node.remove();
        node.parentNode = doc.head;
        doc._headChildren.push(node);
        return node;
      },
      querySelector(sel) {
        return doc.head.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const els = doc.head.children;
        const parts = sel.split(",").map((s) => s.trim());
        return els.filter((el) =>
          parts.some((p) => {
            if (p === 'meta[name="woosh-status"]') {
              return el.tagName === "META" && el.getAttribute("name") === "woosh-status";
            }
            if (p === 'link[rel~="up"]') {
              const rel = (el.getAttribute("rel") || "").split(/\s+/);
              return el.tagName === "LINK" && rel.includes("up");
            }
            if (p === 'link[rel="canonical"]') {
              return el.tagName === "LINK" && el.getAttribute("rel") === "canonical";
            }
            if (p === 'meta[property="og:url"]') {
              return el.tagName === "META" && el.getAttribute("property") === "og:url";
            }
            if (p === 'meta[name="twitter:url"]') {
              return el.tagName === "META" && el.getAttribute("name") === "twitter:url";
            }
            if (p === 'meta[property="twitter:url"]') {
              return el.tagName === "META" && el.getAttribute("property") === "twitter:url";
            }
            if (p === 'script[type="application/ld+json"]:not(#woosh-global-jsonld)') {
              return (
                el.tagName === "SCRIPT" &&
                el.getAttribute("type") === "application/ld+json" &&
                el.getAttribute("id") !== "woosh-global-jsonld"
              );
            }
            return false;
          })
        );
      },
    },
    createElement(tag) {
      return makeMockElement(tag, doc);
    },
  };

  for (const spec of initialNodes) {
    const el = makeMockElement(spec.tag, doc);
    for (const [k, v] of Object.entries(spec.attrs || {})) {
      el.setAttribute(k, v);
    }
    if (spec.textContent) el.textContent = spec.textContent;
    doc.head.appendChild(el);
  }
  return doc;
}

test("computeDefaultNewPagePath strips extension from current path and appends _copy", () => {
  assert.equal(computeDefaultNewPagePath("/_WOOSH_/site/news.html"), "/_WOOSH_/site/news_copy");
  assert.equal(computeDefaultNewPagePath("/about.htm"), "/about_copy");
  assert.equal(computeDefaultNewPagePath("/"), "/index_copy");
  assert.equal(computeDefaultNewPagePath("/docs/"), "/docs/index_copy");
  assert.equal(computeDefaultNewPagePath("/release-v1.2.html"), "/release-v1.2_copy");
  assert.equal(computeDefaultNewPagePath("/v1.2/guide"), "/v1.2/guide_copy");
  assert.equal(normalizeCurrentPagePath("/docs/?edit=1#top"), "/docs/index.html");
});

test("hasFileExtension detects extensions without mistaking dotted versions", () => {
  assert.equal(hasFileExtension("news_copy.html"), true);
  assert.equal(hasFileExtension("news_copy.htm"), true);
  assert.equal(hasFileExtension("news_copy"), false);
  assert.equal(hasFileExtension("release-v1.2_copy"), false);
  assert.equal(hasFileExtension("release-v1.2_copy.html"), true);
});

test("resolveNewPageTargetPath appends .html when extension is missing and resolves relative paths", () => {
  assert.deepEqual(
    resolveNewPageTargetPath("/_WOOSH_/site/news_copy", "/_WOOSH_/site/news.html"),
    {
      ok: true,
      targetPath: "/_WOOSH_/site/news_copy.html",
      siteRelPath: "_WOOSH_/site/news_copy.html",
      filename: "news_copy.html",
    }
  );

  assert.deepEqual(
    resolveNewPageTargetPath("sub/custom_page", "/_WOOSH_/site/news.html"),
    {
      ok: true,
      targetPath: "/_WOOSH_/site/sub/custom_page.html",
      siteRelPath: "_WOOSH_/site/sub/custom_page.html",
      filename: "custom_page.html",
    }
  );

  assert.deepEqual(
    resolveNewPageTargetPath("/release-v1.2_copy", "/release-v1.2.html"),
    {
      ok: true,
      targetPath: "/release-v1.2_copy.html",
      siteRelPath: "release-v1.2_copy.html",
      filename: "release-v1.2_copy.html",
    }
  );

  assert.deepEqual(
    resolveNewPageTargetPath("/custom/page.htm", "/news.html"),
    {
      ok: true,
      targetPath: "/custom/page.htm",
      siteRelPath: "custom/page.htm",
      filename: "page.htm",
    }
  );

  assert.deepEqual(
    resolveNewPageTargetPath("/blog/new-section/", "/news.html"),
    {
      ok: true,
      targetPath: "/blog/new-section/index.html",
      siteRelPath: "blog/new-section/index.html",
      filename: "index.html",
    }
  );
});

test("resolveNewPageTargetPath rejects empty, traversal, self-overwrite, and unsafe paths", () => {
  assert.equal(resolveNewPageTargetPath("", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("/", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("/../../etc/passwd", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("../outside", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("https://evil.com/x.html", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("/.git/config", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("/news.html", "/news.html").ok, false);
  assert.equal(resolveNewPageTargetPath("/news_copy?x=1", "/news.html").ok, false);
});

test("resolveRelUpForNewPage handles sibling, child, and none modes accurately", () => {
  const sibSameDir = resolveRelUpForNewPage({
    relUpMode: "sibling",
    currentPathname: "/docs/manual.html",
    currentUpHref: "index.html",
    currentUpTitle: "Docs",
    currentTitle: "Manual",
    targetPath: "/docs/manual_copy.html",
  });
  assert.deepEqual(sibSameDir, {
    href: "index.html",
    title: "Docs",
    removeExisting: false,
    warning: null,
  });

  const sibDiffDir = resolveRelUpForNewPage({
    relUpMode: "sibling",
    currentPathname: "/docs/manual.html",
    currentUpHref: "index.html",
    currentUpTitle: "Docs",
    currentTitle: "Manual",
    targetPath: "/archive/manual_copy.html",
  });
  assert.deepEqual(sibDiffDir, {
    href: "/docs/index.html",
    title: "Docs",
    removeExisting: false,
    warning: null,
  });

  const sibNoUp = resolveRelUpForNewPage({
    relUpMode: "sibling",
    currentPathname: "/index.html",
    currentUpHref: "",
    targetPath: "/index_copy.html",
  });
  assert.equal(sibNoUp.href, "");
  assert.equal(sibNoUp.removeExisting, true);
  assert.ok(sibNoUp.warning);

  const child = resolveRelUpForNewPage({
    relUpMode: "child",
    currentPathname: "/_WOOSH_/site/docs/",
    currentUpHref: "/",
    currentUpTitle: "Home",
    currentTitle: "Documentation",
    targetPath: "/_WOOSH_/site/docs/new-guide.html",
  });
  assert.deepEqual(child, {
    href: "/_WOOSH_/site/docs/index.html",
    title: "Documentation",
    removeExisting: false,
    warning: null,
  });

  const childRoot = resolveRelUpForNewPage({
    relUpMode: "child",
    currentPathname: "/",
    currentTitle: "Home",
    targetPath: "/about_copy.html",
  });
  assert.equal(childRoot.href, "/");
  assert.equal(childRoot.title, "Home");

  const none = resolveRelUpForNewPage({
    relUpMode: "none",
    currentPathname: "/docs/manual.html",
    currentUpHref: "/docs/index.html",
    targetPath: "/docs/manual_copy.html",
  });
  assert.equal(none.href, "");
  assert.equal(none.removeExisting, true);
  assert.ok(none.warning);
});

test("applyNewPageMetadataToDoc sets draft status, updates/removes rel=up, and rewrites self URLs", () => {
  const doc = makeMockHeadDoc([
    { tag: "meta", attrs: { name: "woosh-status", content: "published" } },
    { tag: "link", attrs: { rel: "up", href: "/docs/index.html", title: "Old Parent" } },
    { tag: "link", attrs: { rel: "canonical", href: "https://example.com/docs/manual.html" } },
    { tag: "meta", attrs: { property: "og:url", content: "https://example.com/docs/manual.html" } },
    { tag: "meta", attrs: { name: "twitter:url", content: "/docs/manual.html" } },
    {
      tag: "script",
      attrs: { type: "application/ld+json", id: "woosh-jsonld-graph" },
      textContent: JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "WebSite", "@id": "https://example.com/#website", url: "https://example.com/" },
          {
            "@type": "WebPage",
            "@id": "https://example.com/docs/manual.html#webpage",
            url: "https://example.com/docs/manual.html",
            mainEntityOfPage: "https://example.com/docs/manual.html",
          },
        ],
      }),
    },
  ]);

  applyNewPageMetadataToDoc(doc, {
    targetPath: "/docs/manual_copy.html",
    relUpHref: "/docs/manual.html",
    relUpTitle: "Manual",
    breadcrumbItems: [
      { position: 1, name: "Home", item: "/" },
      { position: 2, name: "Manual", item: "/docs/manual.html" },
      { position: 3, name: "Manual Copy", item: "https://example.com/docs/manual_copy.html" },
    ],
  });

  assert.equal(doc.head.querySelector('meta[name="woosh-status"]').getAttribute("content"), "draft");
  const upEl = doc.head.querySelector('link[rel~="up"]');
  assert.equal(upEl.getAttribute("href"), "/docs/manual.html");
  assert.equal(upEl.getAttribute("title"), "Manual");
  assert.equal(
    doc.head.querySelector('link[rel="canonical"]').getAttribute("href"),
    "https://example.com/docs/manual_copy.html"
  );
  assert.equal(
    doc.head.querySelector('meta[property="og:url"]').getAttribute("content"),
    "https://example.com/docs/manual_copy.html"
  );
  assert.equal(
    doc.head.querySelector('meta[name="twitter:url"]').getAttribute("content"),
    "/docs/manual_copy.html"
  );

  const ld = JSON.parse(doc.head.querySelector('script[type="application/ld+json"]:not(#woosh-global-jsonld)').textContent);
  assert.equal(ld["@graph"][0].url, "https://example.com/");
  assert.equal(ld["@graph"][1].url, "https://example.com/docs/manual_copy.html");
  assert.equal(ld["@graph"][1]["@id"], "https://example.com/docs/manual_copy.html#webpage");
  assert.equal(ld["@graph"][1].mainEntityOfPage, "https://example.com/docs/manual_copy.html");
  assert.deepEqual(ld["@graph"][1].breadcrumb, { "@id": "https://example.com/docs/manual_copy.html#breadcrumb" });
  const bcNode = ld["@graph"].find((n) => n["@type"] === "BreadcrumbList");
  assert.equal(bcNode.itemListElement.length, 3);
  assert.equal(bcNode.itemListElement[2].name, "Manual Copy");

  // Switching to none removes link[rel="up"] and clears BreadcrumbList when [] is passed
  applyNewPageMetadataToDoc(doc, {
    targetPath: "/docs/manual_copy.html",
    relUpHref: "",
    relUpTitle: "",
    breadcrumbItems: [],
  });
  assert.equal(doc.head.querySelectorAll('link[rel~="up"]').length, 0);
  const clearedLd = JSON.parse(doc.head.querySelector('script[type="application/ld+json"]:not(#woosh-global-jsonld)').textContent);
  assert.equal(clearedLd["@graph"].some((n) => n["@type"] === "BreadcrumbList"), false);
  assert.equal("breadcrumb" in clearedLd["@graph"].find((n) => n["@type"] === "WebPage"), false);
  assert.equal(rewriteUrlPathname("", "/foo.html"), "");

  // Explicit status="published" overrides draft default for Save as Published workflow
  applyNewPageMetadataToDoc(doc, {
    targetPath: "/docs/manual_published.html",
    relUpHref: "/docs/index.html",
    status: "published",
  });
  assert.equal(doc.head.querySelector('meta[name="woosh-status"]').getAttribute("content"), "published");

  // Unknown status falls back safely to "draft"
  applyNewPageMetadataToDoc(doc, {
    targetPath: "/docs/manual_draft.html",
    status: "unexpected",
  });
  assert.equal(doc.head.querySelector('meta[name="woosh-status"]').getAttribute("content"), "draft");
});
