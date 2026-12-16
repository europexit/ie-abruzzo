import test from "node:test";
import assert from "node:assert/strict";
import { extractBodyContent, resolveFragmentPathname } from "./IncludeHtml.js";

test("extractBodyContent filters by tag and rewrites systemRoot/sitemapUrl", () => {
  const html = `<html><body><main><a href="/_WOOSH_/sitemap.html">Map</a><script src="/_WOOSH_/woosh.js"></script></main></body></html>`;
  const result = extractBodyContent({
    html,
    tagname: "main",
    systemRoot: "/_SYS_",
    sitemapUrl: "/site-map.html",
  });
  assert.ok(result.includes('href="/site-map.html"'));
  assert.ok(result.includes('src="/_SYS_/woosh.js"'));
  assert.ok(!result.includes("<body"));
});

test("resolveFragmentPathname extracts clean normalized pathname", () => {
  assert.equal(resolveFragmentPathname("/assets/nav.html?v=2"), "/assets/nav.html");
  assert.equal(resolveFragmentPathname(""), "");
});
