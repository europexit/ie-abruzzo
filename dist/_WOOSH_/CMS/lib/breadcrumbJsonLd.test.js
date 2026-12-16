import test from "node:test";
import assert from "node:assert/strict";

import {
  extractBreadcrumbListFromJsonLd,
  readBreadcrumbItemsFromDocument,
} from "../../plugins/vanilla/jsonld-breadcrumbs/JsonLdBreadcrumbs.js";
import {
  normalizeBreadcrumbItems,
  extractBreadcrumbItems,
  extractBreadcrumbItemsFromHtml,
  buildBreadcrumbListNode,
  mergeBreadcrumbListIntoJsonLd,
  appendCurrentPageCrumb,
  resolveBreadcrumbListFromRelUp,
} from "./breadcrumbJsonLd.js";

test("extractBreadcrumbListFromJsonLd supports @graph, flat BreadcrumbList, array wrapper, sorting, and fallback urls", () => {
  const graphItems = extractBreadcrumbListFromJsonLd({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", name: "WOOSH" },
      { "@type": "WebPage", name: "Manual", breadcrumb: { "@id": "/docs/manual.html#breadcrumb" } },
      {
        "@type": "BreadcrumbList",
        "@id": "/docs/manual.html#breadcrumb",
        itemListElement: [
          { "@type": "ListItem", position: 3, name: "Manual", item: { "@id": "/docs/manual.html" } },
          { "@type": "ListItem", position: 1, name: "Home", item: "/" },
          { "@type": "ListItem", position: 2, name: "Docs", item: { url: "/docs/" } },
        ],
      },
    ],
  });

  assert.deepEqual(graphItems, [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "Docs", item: "/docs/" },
    { position: 3, name: "Manual", item: "/docs/manual.html" },
  ]);

  const flatItems = extractBreadcrumbListFromJsonLd([
    { "@type": "WebSite", name: "Ignored" },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Root", item: "/" },
        { "@type": "ListItem", position: 2, name: "Leaf" },
      ],
    },
  ]);
  assert.deepEqual(flatItems, [
    { position: 1, name: "Root", item: "/" },
    { position: 2, name: "Leaf", item: "" },
  ]);

  assert.deepEqual(extractBreadcrumbListFromJsonLd({ "@type": "WebPage" }), []);
});

test("readBreadcrumbItemsFromDocument ignores woosh-global-jsonld and parses head scripts", () => {
  const scripts = [
    {
      getAttribute: (k) => (k === "id" ? "woosh-global-jsonld" : "application/ld+json"),
      textContent: JSON.stringify({
        "@type": "BreadcrumbList",
        itemListElement: [{ "@type": "ListItem", position: 1, name: "Global Ignored", item: "/" }],
      }),
    },
    {
      getAttribute: (k) => (k === "id" ? "woosh-jsonld-graph" : "application/ld+json"),
      textContent: JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: "/" },
              { "@type": "ListItem", position: 2, name: "News", item: "/news.html" },
            ],
          },
        ],
      }),
    },
  ];

  const mockDoc = {
    head: {
      querySelectorAll(sel) {
        assert.equal(sel, 'script[type="application/ld+json"]:not(#woosh-global-jsonld)');
        return [scripts[1]];
      },
    },
    querySelectorAll() {
      return [];
    },
  };

  assert.deepEqual(readBreadcrumbItemsFromDocument(mockDoc), [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "News", item: "/news.html" },
  ]);
});

test("mergeBreadcrumbListIntoJsonLd places BreadcrumbList in @graph and links pageNode.breadcrumb", () => {
  const merged = mergeBreadcrumbListIntoJsonLd(
    {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", "@id": "/#website", url: "/" },
        { "@type": "WebPage", "@id": "/about.html#webpage", url: "/about.html", name: "About" },
      ],
    },
    [
      { position: 1, name: "Home", item: "/" },
      { position: 2, name: "About", item: "/about.html" },
    ],
    "/about.html"
  );

  const pageNode = merged["@graph"].find((n) => n["@type"] === "WebPage");
  const bcNode = merged["@graph"].find((n) => n["@type"] === "BreadcrumbList");

  assert.deepEqual(pageNode.breadcrumb, { "@id": "/about.html#breadcrumb" });
  assert.equal(bcNode["@id"], "/about.html#breadcrumb");
  assert.equal(bcNode.itemListElement.length, 2);
  assert.equal(bcNode.itemListElement[1].name, "About");

  // Clearing items removes BreadcrumbList node and unlinks pageNode.breadcrumb
  const cleared = mergeBreadcrumbListIntoJsonLd(merged, [], "/about.html");
  assert.equal(cleared["@graph"].some((n) => n["@type"] === "BreadcrumbList"), false);
  assert.equal("breadcrumb" in cleared["@graph"].find((n) => n["@type"] === "WebPage"), false);

  // Also upgrades a flat page node cleanly
  const upgraded = mergeBreadcrumbListIntoJsonLd(
    { "@context": "https://schema.org", "@type": "Article", headline: "Post" },
    [{ name: "Home", item: "/" }],
    "/post.html"
  );
  assert.ok(Array.isArray(upgraded["@graph"]));
  assert.equal(upgraded["@graph"].length, 2);
  assert.deepEqual(upgraded["@graph"][0].breadcrumb, { "@id": "/post.html#breadcrumb" });
});

test("appendCurrentPageCrumb appends and avoids duplicating trailing self crumb", () => {
  const base = normalizeBreadcrumbItems([
    { name: "Home", item: "/" },
    { name: "Docs", item: "/docs/index.html" },
  ]);

  const appended = appendCurrentPageCrumb(base, {
    currentTitle: "Manual",
    currentUrl: "/docs/manual.html",
    currentOrigin: "https://example.org",
  });
  assert.deepEqual(appended, [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "Docs", item: "/docs/index.html" },
    { position: 3, name: "Manual", item: "/docs/manual.html" },
  ]);

  const replaced = appendCurrentPageCrumb(appended, {
    currentTitle: "Manual Updated",
    currentUrl: "https://example.org/docs/manual.html",
    currentOrigin: "https://example.org",
  });
  assert.deepEqual(replaced, [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "Docs", item: "/docs/index.html" },
    { position: 3, name: "Manual Updated", item: "https://example.org/docs/manual.html" },
  ]);

  assert.equal(buildBreadcrumbListNode([], "/x.html"), null);
});

test("extractBreadcrumbItemsFromHtml extracts BreadcrumbList from parent HTML", () => {
  const html = `<!DOCTYPE html><html><head>
    <script type="application/ld+json" id="woosh-global-jsonld">{"@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Global"}]}</script>
    <script type="application/ld+json" id="woosh-jsonld-graph">{
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "BreadcrumbList", "itemListElement": [
          { "@type": "ListItem", "position": 1, "name": "Home", "item": "/" },
          { "@type": "ListItem", "position": 2, "name": "Docs", "item": "/docs/index.html" }
        ]}
      ]
    }</script>
  </head><body></body></html>`;

  assert.deepEqual(extractBreadcrumbItemsFromHtml(html), [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "Docs", item: "/docs/index.html" },
  ]);
  assert.deepEqual(extractBreadcrumbItems({ "@type": "WebSite" }), []);
});

test("resolveBreadcrumbListFromRelUp inherits same-origin parent BreadcrumbList, warns when missing, and handles cross-site title", async () => {
  // 1. Same-origin parent with BreadcrumbList
  const okResult = await resolveBreadcrumbListFromRelUp({
    upHref: "/docs/index.html",
    currentTitle: "Components Guide | WOOSH",
    currentUrl: "/docs/components.html",
    currentPathname: "/docs/components.html",
    currentOrigin: "https://example.org",
    readParentHtmlFn: async (path) => {
      assert.equal(path, "/docs/index.html");
      return `<html><head><script type="application/ld+json" id="woosh-jsonld-graph">${JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: "/" },
              { "@type": "ListItem", position: 2, name: "Docs", item: "/docs/index.html" },
            ],
          },
        ],
      })}</script></head></html>`;
    },
  });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.source, "parent-breadcrumblist");
  assert.equal(okResult.warning, null);
  assert.deepEqual(okResult.items, [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "Docs", item: "/docs/index.html" },
    { position: 3, name: "Components Guide", item: "/docs/components.html" },
  ]);

  // 2. Same-origin parent missing BreadcrumbList -> warning
  const missingParentBc = await resolveBreadcrumbListFromRelUp({
    upHref: "/docs/index.html",
    currentTitle: "Manual",
    currentUrl: "/docs/manual.html",
    currentPathname: "/docs/manual.html",
    currentOrigin: "https://example.org",
    readParentHtmlFn: async () => "<html><head><title>Docs</title></head></html>",
  });
  assert.equal(missingParentBc.ok, false);
  assert.equal(missingParentBc.reason, "missing-parent-breadcrumblist");
  assert.ok(missingParentBc.warning.includes("/docs/index.html"));

  // 3. Same-origin parent fetch failure -> warning
  const fetchFailed = await resolveBreadcrumbListFromRelUp({
    upHref: "/missing.html",
    currentTitle: "Leaf",
    currentUrl: "/leaf.html",
    currentPathname: "/leaf.html",
    currentOrigin: "https://example.org",
    readParentHtmlFn: async () => null,
  });
  assert.equal(fetchFailed.ok, false);
  assert.equal(fetchFailed.reason, "fetch-failed");
  assert.ok(fetchFailed.warning.includes("/missing.html"));

  // 4. Cross-site rel=up with title -> uses title, avoids fetch
  let fetchedCrossSite = false;
  const crossWithTitle = await resolveBreadcrumbListFromRelUp({
    upHref: "https://site.org/",
    upTitle: "Site Root",
    currentTitle: "Section Home",
    currentUrl: "https://section.site.org/index.html",
    currentPathname: "/index.html",
    currentOrigin: "https://section.site.org",
    readParentHtmlFn: async () => {
      fetchedCrossSite = true;
      return null;
    },
  });
  assert.equal(fetchedCrossSite, false);
  assert.equal(crossWithTitle.ok, true);
  assert.equal(crossWithTitle.source, "cross-site-rel-up");
  assert.equal(crossWithTitle.warning, null);
  assert.deepEqual(crossWithTitle.items, [
    { position: 1, name: "Site Root", item: "https://site.org/" },
    { position: 2, name: "Section Home", item: "https://section.site.org/index.html" },
  ]);

  // 5. Cross-site rel=up without title -> hostname fallback + warning
  const crossWithoutTitle = await resolveBreadcrumbListFromRelUp({
    upHref: "https://site.org/",
    upTitle: "",
    currentTitle: "Section Home",
    currentUrl: "https://section.site.org/index.html",
    currentPathname: "/index.html",
    currentOrigin: "https://section.site.org",
  });
  assert.equal(crossWithoutTitle.ok, true);
  assert.equal(crossWithoutTitle.items[0].name, "site.org");
  assert.ok(crossWithoutTitle.warning);

  // 6. Self-root
  const selfRoot = await resolveBreadcrumbListFromRelUp({
    upHref: "/",
    currentTitle: "Home",
    currentUrl: "/",
    currentPathname: "/index.html",
    currentOrigin: "https://example.org",
  });
  assert.equal(selfRoot.ok, true);
  assert.equal(selfRoot.source, "self-root");
  assert.deepEqual(selfRoot.items, [{ position: 1, name: "Home", item: "/" }]);
});
