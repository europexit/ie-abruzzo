import test from "node:test";
import assert from "node:assert/strict";
import { JsonLdBreadcrumbs, extractBreadcrumbListFromJsonLd } from "./JsonLdBreadcrumbs.js";

test("extractBreadcrumbListFromJsonLd extracts and sorts standalone and @graph lists", () => {
  assert.equal(typeof JsonLdBreadcrumbs, "function");

  const items = extractBreadcrumbListFromJsonLd({
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 2, name: "Docs", item: "/docs/" },
          { "@type": "ListItem", position: 1, name: "Home", item: "/" },
        ],
      },
    ],
  });

  assert.deepEqual(items, [
    { position: 1, name: "Home", item: "/" },
    { position: 2, name: "Docs", item: "/docs/" },
  ]);
});
