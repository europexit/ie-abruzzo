import test from "node:test";
import assert from "node:assert/strict";
import { fillJsonLdFallbackFields, applyMetaFallbacks } from "./MetaFallbacks.js";

test("fillJsonLdFallbackFields populates missing @graph WebPage fields without overwriting explicit values", () => {
  const graphDoc = {
    "@graph": [
      { "@type": "WebSite", name: "My Site" },
      { "@type": "WebPage", headline: "Explicit Heading" },
    ],
  };
  fillJsonLdFallbackFields(graphDoc, {
    pageTitle: "Fallback Title",
    pageDescription: "Desc",
    pageUrl: "https://example.com/about",
  });
  assert.equal(graphDoc["@graph"][1].headline, "Explicit Heading");
  assert.equal(graphDoc["@graph"][1].description, "Desc");
  assert.equal(graphDoc["@graph"][1].url, "https://example.com/about");
  assert.doesNotThrow(() => applyMetaFallbacks());
});
