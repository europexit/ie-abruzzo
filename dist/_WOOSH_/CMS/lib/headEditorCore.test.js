import test from "node:test";
import assert from "node:assert/strict";

import {
  createHeadBlock,
  cloneHeadBlocks,
  resetHeadBlockSeq,
  getBlockAttribute,
  setBlockAttribute,
  isVoidHeadTag,
  isRawTextHeadTag,
  isJsonLdBlock,
  isRuntimeHeadArtifact,
  validateJsonLdText,
  serializeBlockToHtml,
  serializeBlocksToHeadHtml,
  describeHeadBlock,
  createPresetHeadBlock,
  buildMetaSummaryFromBlocks,
  mergeHeadValuesIntoJsonLd,
  scanAutofillCandidates,
  extractHeadBlocksFromDocument,
  applyHeadBlocksToDocument,
} from "./headEditorCore.js";
import { syncMetadata } from "./syncMetadata.js";

// ── Minimal Mock DOM for Node tests of extract/apply/syncMetadata ──────────
function makeMockDocument({ htmlLang = "", headChildren = [] } = {}) {
  const doc = {
    _headChildren: [],
    documentElement: {
      _attrs: new Map(),
      getAttribute(k) {
        return this._attrs.has(k) ? this._attrs.get(k) : null;
      },
      setAttribute(k, v) {
        this._attrs.set(k, String(v));
      },
      removeAttribute(k) {
        this._attrs.delete(k);
      },
      hasAttribute(k) {
        return this._attrs.has(k);
      },
    },
    head: {
      get childNodes() {
        return doc._headChildren;
      },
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
        if (sel === 'link[rel="canonical"]' || sel === 'link[rel="up"]') {
          const m = sel.match(/rel="([^"]+)"/);
          const relVal = m?.[1];
          return (
            doc._headChildren.find(
              (n) => n.nodeType === 1 && n.tagName === "LINK" && n.getAttribute("rel") === relVal
            ) || null
          );
        }
        return null;
      },
    },
    createElement(tag) {
      return makeMockElement(tag, doc);
    },
    createTextNode(text) {
      return {
        nodeType: 3,
        textContent: text,
        remove() {
          const i = doc._headChildren.indexOf(this);
          if (i !== -1) doc._headChildren.splice(i, 1);
        },
      };
    },
    importNode(el) {
      const cloned = makeMockElement(el.tagName, doc);
      el.attributes.forEach((a) => cloned.setAttribute(a.name, a.value));
      cloned.textContent = el.textContent;
      cloned.innerHTML = el.innerHTML;
      return cloned;
    },
  };

  if (htmlLang) doc.documentElement.setAttribute("lang", htmlLang);
  for (const child of headChildren) {
    if (child.nodeType === 8) {
      child.remove = () => {
        const i = doc._headChildren.indexOf(child);
        if (i !== -1) doc._headChildren.splice(i, 1);
      };
      doc._headChildren.push(child);
    } else {
      const el = makeMockElement(child.tag, doc);
      (child.attrs || []).forEach((a) => el.setAttribute(a.name, a.value));
      if (child.text !== undefined) el.textContent = child.text;
      if (child.innerHTML !== undefined) el.innerHTML = child.innerHTML;
      doc._headChildren.push(el);
    }
  }
  return doc;
}

function makeMockElement(tag, ownerDoc) {
  const upper = String(tag).toUpperCase();
  const attrList = [];
  const el = {
    nodeType: 1,
    tagName: upper,
    textContent: "",
    innerHTML: "",
    get id() {
      return el.getAttribute("id") || "";
    },
    get attributes() {
      return attrList;
    },
    hasAttribute(name) {
      return attrList.some((a) => a.name.toLowerCase() === String(name).toLowerCase());
    },
    getAttribute(name) {
      const found = attrList.find((a) => a.name.toLowerCase() === String(name).toLowerCase());
      return found ? found.value : null;
    },
    setAttribute(name, value) {
      const lower = String(name).toLowerCase();
      const found = attrList.find((a) => a.name.toLowerCase() === lower);
      if (found) found.value = String(value);
      else attrList.push({ name, value: String(value) });
    },
    remove() {
      const i = ownerDoc._headChildren.indexOf(el);
      if (i !== -1) ownerDoc._headChildren.splice(i, 1);
    },
  };
  return el;
}

test("tag classification & block attribute helpers", () => {
  resetHeadBlockSeq(1);
  assert.equal(isVoidHeadTag("meta"), true);
  assert.equal(isVoidHeadTag("link"), true);
  assert.equal(isVoidHeadTag("base"), true);
  assert.equal(isVoidHeadTag("title"), false);
  assert.equal(isRawTextHeadTag("script"), true);
  assert.equal(isRawTextHeadTag("style"), true);
  assert.equal(isRawTextHeadTag("title"), true);
  assert.equal(isRawTextHeadTag("noscript"), false);

  const meta = createHeadBlock({
    tag: "meta",
    attrs: [
      { name: "name", value: "description" },
      { name: "content", value: "Hello" },
      { name: "data-woosh-artifact", value: "true" },
    ],
    innerHTML: "ignored on void",
  });
  assert.equal(meta.innerHTML, "");
  assert.equal(getBlockAttribute(meta, "NAME"), "description");
  assert.equal(getBlockAttribute(meta, "data-woosh-artifact"), "");

  const updated = setBlockAttribute(meta, "content", "Updated");
  assert.equal(getBlockAttribute(updated, "content"), "Updated");
  assert.equal(getBlockAttribute(meta, "content"), "Hello");

  const removed = setBlockAttribute(updated, "content", "", { remove: true });
  assert.equal(getBlockAttribute(removed, "content"), "");

  const cloned = cloneHeadBlocks([updated]);
  cloned[0].attrs[1].value = "Mutated";
  assert.equal(getBlockAttribute(updated, "content"), "Updated");
});

test("JSON-LD block detection, validation & innerHTML serialization", () => {
  const ld = createPresetHeadBlock("jsonld");
  assert.equal(isJsonLdBlock(ld), true);
  assert.equal(validateJsonLdText(ld.innerHTML).valid, true);

  const invalid = validateJsonLdText("{ bad json");
  assert.equal(invalid.valid, false);
  assert.ok(invalid.error);

  const serialized = serializeBlockToHtml({
    tag: "script",
    attrs: [{ name: "type", value: "application/ld+json" }],
    innerHTML: '{"@type":"WebPage","headline":"A & B </script>"}',
  });
  assert.ok(serialized.startsWith('<script type="application/ld+json">'));
  assert.ok(serialized.includes("<\\/script>"));
  assert.ok(serialized.endsWith("</script>"));

  const multi = serializeBlocksToHeadHtml([
    createHeadBlock({ tag: "title", innerHTML: "Docs & Guides" }),
    createHeadBlock({
      tag: "meta",
      attrs: [
        { name: "name", value: "description" },
        { name: "content", value: 'Say "hi"' },
      ],
    }),
  ]);
  assert.equal(
    multi,
    '<title>Docs &amp; Guides</title>\n<meta name="description" content="Say &quot;hi&quot;">'
  );
});

test("describeHeadBlock summarizes standard, JSON-LD, and custom tags cleanly", () => {
  const titleDesc = describeHeadBlock(createHeadBlock({ tag: "title", innerHTML: "Home" }));
  assert.equal(titleDesc.badge, "TITLE");
  assert.equal(titleDesc.subtitle, "Home");

  const ogDesc = describeHeadBlock(
    createHeadBlock({
      tag: "meta",
      attrs: [
        { name: "property", value: "og:title" },
        { name: "content", value: "Social Title" },
      ],
    })
  );
  assert.equal(ogDesc.badge, "OG/META");
  assert.equal(ogDesc.title, 'meta[property="og:title"]');
  assert.equal(ogDesc.subtitle, "Social Title");

  const ldDesc = describeHeadBlock(createPresetHeadBlock("jsonld"));
  assert.equal(ldDesc.badge, "JSON-LD");
  assert.equal(ldDesc.isJsonLd, true);
  assert.ok(ldDesc.subtitle.includes("WebPage"));

  const customDesc = describeHeadBlock(
    createHeadBlock({
      tag: "noscript",
      attrs: [{ name: "id", value: "ns" }],
      innerHTML: "<p>Enable JS</p>",
    })
  );
  assert.equal(customDesc.badge, "NOSCRIPT");
  assert.equal(customDesc.title, "noscript#ns");
});

test("mergeHeadValuesIntoJsonLd enriches valid JSON-LD and builds @graph when empty", () => {
  const blocks = [
    createHeadBlock({ tag: "title", innerHTML: "About Us" }),
    createHeadBlock({
      tag: "meta",
      attrs: [
        { name: "name", value: "description" },
        { name: "content", value: "Story of Woosh" },
      ],
    }),
    createHeadBlock({
      tag: "meta",
      attrs: [
        { name: "name", value: "author" },
        { name: "content", value: "Ada Lovelace" },
      ],
    }),
    createHeadBlock({
      tag: "link",
      attrs: [
        { name: "rel", value: "canonical" },
        { name: "href", value: "https://example.com/about.html" },
      ],
    }),
  ];

  const enriched = JSON.parse(
    mergeHeadValuesIntoJsonLd(
      JSON.stringify({ "@context": "https://schema.org", "@type": "AboutPage" }),
      blocks,
      "en"
    )
  );
  assert.equal(enriched.headline, "About Us");
  assert.equal(enriched.description, "Story of Woosh");
  assert.equal(enriched.author.name, "Ada Lovelace");
  assert.equal(enriched.mainEntityOfPage, "https://example.com/about.html");

  const built = JSON.parse(
    mergeHeadValuesIntoJsonLd("", blocks, "en", {
      baseUrl: "https://example.com",
      name: { title: "Example Site" },
    })
  );
  assert.ok(Array.isArray(built["@graph"]));

  const preservedGraph = JSON.parse(
    mergeHeadValuesIntoJsonLd(
      JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "WebSite", "@id": "https://example.com/#website" },
          {
            "@type": "BreadcrumbList",
            "@id": "https://example.com/about.html#breadcrumb",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: "https://example.com/" },
              { "@type": "ListItem", position: 2, name: "About Us", item: "https://example.com/about.html" },
            ],
          },
        ],
      }),
      blocks,
      "en"
    )
  );
  const bc = preservedGraph["@graph"].find((n) => n["@type"] === "BreadcrumbList");
  assert.equal(bc.itemListElement.length, 2);
  assert.equal(bc.headline, undefined);
});

test("scanAutofillCandidates scans current head, JSON-LD, page content, site config, and peer pages", () => {
  const titleBlock = createHeadBlock({ tag: "title", innerHTML: "Page Alpha" });
  const ogTitleBlock = createHeadBlock({
    tag: "meta",
    attrs: [
      { name: "property", value: "og:title" },
      { name: "content", value: "" },
    ],
  });
  const ogDescBlock = createHeadBlock({
    tag: "meta",
    attrs: [
      { name: "property", value: "og:description" },
      { name: "content", value: "" },
    ],
  });
  const ldBlock = createHeadBlock({
    tag: "script",
    attrs: [{ name: "type", value: "application/ld+json" }],
    innerHTML: JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Article",
      description: "JSON-LD Article Summary",
    }),
  });

  const allBlocks = [titleBlock, ogTitleBlock, ogDescBlock, ldBlock];

  const titleCandidates = scanAutofillCandidates({
    block: ogTitleBlock,
    targetAttr: "content",
    blocks: allBlocks,
    htmlLang: "en",
    pageContext: {
      pathname: "/alpha.html",
      h1: "Heading Alpha",
      firstParagraph: "Intro paragraph text for alpha page.",
      images: [{ src: "/img/hero.png", alt: "Hero" }],
      times: [],
    },
    siteConfig: {
      baseUrl: "https://example.org",
      name: { title: "My Global Site", description: "Global Desc" },
    },
    sitePages: [
      {
        path: "/beta.html",
        title: "Page Beta",
        description: "Beta summary",
        headTags: [
          {
            tag: "meta",
            attrs: [
              { name: "property", value: "og:title" },
              { name: "content", value: "Peer Beta OG Title" },
            ],
            text: "",
          },
        ],
      },
    ],
  });

  const values = titleCandidates.map((c) => c.value);
  assert.ok(values.includes("Page Alpha"), "should find <title> in current head");
  assert.ok(values.includes("Heading Alpha"), "should find <h1> from page content");
  assert.ok(values.includes("Peer Beta OG Title"), "should find same key from peer page");

  const descCandidates = scanAutofillCandidates({
    block: ogDescBlock,
    targetAttr: "content",
    blocks: allBlocks,
    htmlLang: "en",
    pageContext: {
      pathname: "/alpha.html",
      h1: "Heading Alpha",
      firstParagraph: "Intro paragraph text for alpha page.",
      images: [],
      times: [],
    },
  });
  const descValues = descCandidates.map((c) => c.value);
  assert.ok(descValues.includes("JSON-LD Article Summary"));
  assert.ok(descValues.includes("Intro paragraph text for alpha page."));

  // Key suggestion mode (`name` / `property` / `rel`)
  const keyCandidates = scanAutofillCandidates({
    block: ogTitleBlock,
    targetAttr: "property",
    blocks: allBlocks,
    sitePages: [
      {
        path: "/beta.html",
        headTags: [
          {
            tag: "meta",
            attrs: [
              { name: "property", value: "og:locale" },
              { name: "content", value: "en_US" },
            ],
          },
        ],
      },
    ],
  });
  assert.ok(keyCandidates.some((c) => c.value === "og:locale"));
  assert.ok(keyCandidates.some((c) => c.value === "og:description"));
});

test("extractHeadBlocksFromDocument, applyHeadBlocksToDocument, and syncMetadata preserve artifacts & arbitrary head tags", () => {
  const sourceDoc = makeMockDocument({
    htmlLang: "en",
    headChildren: [
      { tag: "meta", attrs: [{ name: "charset", value: "UTF-8" }] },
      { tag: "title", text: "Authored & Title" },
      {
        tag: "script",
        attrs: [{ name: "type", value: "application/ld+json" }],
        text: '{"@context":"https://schema.org","@type":"WebPage"}',
      },
      {
        tag: "style",
        attrs: [{ name: "id", value: "woosh-structural-fallback-css" }],
        text: "body{}",
      },
      {
        tag: "meta",
        attrs: [
          { name: "name", value: "temp-runtime" },
          { name: "data-woosh-artifact", value: "true" },
        ],
      },
    ],
  });

  const { htmlLang, blocks } = extractHeadBlocksFromDocument(sourceDoc);
  assert.equal(htmlLang, "en");
  assert.equal(blocks.length, 3);
  assert.equal(blocks[1].innerHTML, "Authored & Title");

  // Add a custom tag and apply back
  blocks.push(
    createHeadBlock({
      tag: "meta",
      attrs: [
        { name: "name", value: "custom-author-tag" },
        { name: "content", value: "custom-val" },
      ],
    })
  );
  applyHeadBlocksToDocument(sourceDoc, blocks, "fr");
  assert.equal(sourceDoc.documentElement.getAttribute("lang"), "fr");

  // Runtime artifacts should still be present at end of head
  const runtimeEls = sourceDoc.head.children.filter((el) => isRuntimeHeadArtifact(el));
  assert.equal(runtimeEls.length, 2);

  // Sync to pristine target document (like serializer renderOriginal=true)
  const targetDoc = makeMockDocument({
    htmlLang: "it",
    headChildren: [
      { nodeType: 8, textContent: " preserved comment " },
      { tag: "title", text: "Stale Title" },
    ],
  });
  syncMetadata(targetDoc, sourceDoc);

  assert.equal(targetDoc.documentElement.getAttribute("lang"), "fr");
  const targetElements = targetDoc.head.children;
  assert.equal(targetElements.length, 4);
  assert.equal(targetElements[1].textContent, "Authored & Title");
  assert.equal(targetElements[3].getAttribute("name"), "custom-author-tag");
  assert.equal(
    targetDoc.head.childNodes.some((n) => n.nodeType === 8),
    true,
    "HTML comments in target head should be preserved"
  );
});
