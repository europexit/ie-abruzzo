import test from "node:test";
import assert from "node:assert/strict";

import {
  isPublicHttpUrl,
  getLighthouseGuidance,
  runSeoAudit,
} from "./SeoAuditor.js";

function makeSeoMockDoc({ scripts = [], links = [] } = {}) {
  const makeEl = (tag, attrs = {}, text = "") => ({
    tagName: tag.toUpperCase(),
    textContent: text,
    getAttribute(k) {
      return k in attrs ? attrs[k] : null;
    },
    hasAttribute(k) {
      return k in attrs;
    },
  });

  const titleEl = makeEl("title", {}, "Optimal Length Page Title For Audit Testing");
  const descEl = makeEl("meta", {
    name: "description",
    content: "This is an optimal length meta description used exclusively inside unit tests for SEO auditor verification checks.",
  });
  const h1El = makeEl("h1", {}, "Primary Test Heading");
  const vpEl = makeEl("meta", { name: "viewport", content: "width=device-width, initial-scale=1.0" });

  return {
    title: titleEl.textContent,
    documentElement: {
      getAttribute: (k) => (k === "lang" ? "en" : null),
    },
    querySelector(sel) {
      if (sel === "title") return titleEl;
      if (sel === 'meta[name="description"]') return descEl;
      if (sel === 'meta[name="viewport"]') return vpEl;
      if (sel === 'link[rel="canonical"]') return makeEl("link", { rel: "canonical", href: "https://example.com/page.html" });
      if (sel === 'link[rel~="up"][href]') {
        return links.find((l) => String(l.rel || "").split(/\s+/).includes("up") && l.href)
          ? makeEl("link", links.find((l) => String(l.rel || "").split(/\s+/).includes("up") && l.href))
          : null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'script[type="application/ld+json"]') {
        return scripts.map((s) => makeEl("script", { type: "application/ld+json" }, s));
      }
      if (sel === "h1") return [h1El];
      return [];
    },
  };
}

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

test("runSeoAudit validates BreadcrumbList inside JSON-LD @graph and warns when rel=up lacks BreadcrumbList", () => {
  const passAudit = runSeoAudit(
    makeSeoMockDoc({
      links: [{ rel: "up", href: "/docs/index.html" }],
      scripts: [
        JSON.stringify({
          "@context": "https://schema.org",
          "@graph": [
            { "@type": "WebPage", name: "Guide" },
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: "/" },
                { "@type": "ListItem", position: 2, name: "Guide", item: "/docs/guide.html" },
              ],
            },
          ],
        }),
      ],
    })
  );
  const bcPass = passAudit.checks.find((c) => c.name === "BreadcrumbList (JSON-LD)");
  assert.equal(bcPass.status, "pass");
  assert.ok(bcPass.detail.includes("2 item(s)"));

  const warnAudit = runSeoAudit(
    makeSeoMockDoc({
      links: [{ rel: "up", href: "/docs/index.html" }],
      scripts: [JSON.stringify({ "@context": "https://schema.org", "@type": "WebPage", name: "Guide" })],
    })
  );
  const bcWarn = warnAudit.checks.find((c) => c.name === "BreadcrumbList (JSON-LD)");
  assert.equal(bcWarn.status, "warn");
  assert.ok(warnAudit.suggestions.some((s) => s.text.includes("BreadcrumbList")));
});
