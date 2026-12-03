import test from "node:test";
import assert from "node:assert/strict";

import {
  isPublicHttpUrl,
  getLighthouseGuidance,
} from "./SeoAuditor.js";

test("isPublicHttpUrl distinguishes public URLs from local/private origins", () => {
  assert.equal(isPublicHttpUrl("https://example.com/about/"), true);
  assert.equal(isPublicHttpUrl("http://sub.wooshcms.org/docs"), true);

  assert.equal(isPublicHttpUrl("http://localhost:3000/"), false);
  assert.equal(isPublicHttpUrl("http://127.0.0.1:8080/index.html"), false);
  assert.equal(isPublicHttpUrl("http://[::1]:3000/"), false);
  assert.equal(isPublicHttpUrl("http://192.168.1.42/"), false);
  assert.equal(isPublicHttpUrl("http://10.0.0.5/"), false);
  assert.equal(isPublicHttpUrl("http://172.16.0.10/"), false);
  assert.equal(isPublicHttpUrl("http://site.local/"), false);
  assert.equal(isPublicHttpUrl("file:///tmp/index.html"), false);
  assert.equal(isPublicHttpUrl("not-a-url"), false);
});

test("getLighthouseGuidance adapts instructions for Chromium vs Firefox and public vs local URLs", () => {
  const chromePublic = getLighthouseGuidance("https://example.com/page.html", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
    platform: "MacIntel",
  });
  assert.equal(chromePublic.browserLabel, "Chrome");
  assert.equal(chromePublic.hasDevToolsLighthouse, true);
  assert.equal(chromePublic.shortcut, "Cmd + Option + I");
  assert.equal(chromePublic.isPublicUrl, true);
  assert.equal(
    chromePublic.psiUrl,
    "https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fexample.com%2Fpage.html"
  );
  assert.equal(chromePublic.cliCommand, 'npx lighthouse "https://example.com/page.html" --view');
  assert.equal(chromePublic.privateUrlNote, null);

  const braveLocal = getLighthouseGuidance("http://localhost:3000/", {
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
    platform: "Linux x86_64",
    brave: {},
  });
  assert.equal(braveLocal.browserLabel, "Brave");
  assert.equal(braveLocal.hasDevToolsLighthouse, true);
  assert.equal(braveLocal.shortcut, "F12 or Ctrl + Shift + I");
  assert.equal(braveLocal.isPublicUrl, false);
  assert.equal(braveLocal.psiUrl, null);
  assert.equal(braveLocal.cliCommand, 'npx lighthouse "http://localhost:3000/" --view');
  assert.ok(braveLocal.privateUrlNote);

  const firefoxPublic = getLighthouseGuidance("https://example.org/", {
    userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
    platform: "Linux x86_64",
  });
  assert.equal(firefoxPublic.browserLabel, "Firefox");
  assert.equal(firefoxPublic.hasDevToolsLighthouse, false);
  assert.equal(firefoxPublic.badgeText, "External / CLI");
  assert.equal(firefoxPublic.isPublicUrl, true);
  assert.ok(firefoxPublic.psiUrl.includes("pagespeed.web.dev"));
});
