import test from "node:test";
import assert from "node:assert/strict";

import {
  parseSocialPostHtml,
  buildSocialPostHtml,
  deriveSocialMetaDefaults,
  isSocialImageAsset,
  deriveFileLabel,
} from "./socialPostCore.js";

test("buildSocialPostHtml and parseSocialPostHtml round-trip hero image, single <pre> body with CRs, and bottom attachments without woosh-* classes", () => {
  const model = {
    topImage: { src: "/assets/2026/hero.webp", alt: "Sunset cliff" },
    bodyText: "Morning reflection\nLine two with <angle> & quotes \"here\"\nLine three",
    bottomImages: [
      { src: "/assets/2026/photo-1.jpg", alt: "First" },
      { src: "/assets/2026/photo-2.png", alt: "Second" },
    ],
    bottomFiles: [
      { href: "/assets/2026/notes.pdf", label: "Field Notes PDF" },
      { href: "/assets/2026/data.csv", label: "data.csv" },
    ],
  };

  const html = buildSocialPostHtml(model);
  assert.equal(html.includes("woosh-"), false);
  assert.equal(html.includes("data-woosh-artifact"), false);
  assert.match(html, /<figure data-social="hero">/);
  assert.match(html, /<pre data-social="body">/);
  assert.match(html, /<div data-social="attachments-images">/);
  assert.match(html, /<div data-social="attachments-files">/);

  const parsed = parseSocialPostHtml(html);
  assert.deepEqual(parsed, model);
});

test("parseSocialPostHtml extracts text, first hero image, extra images, and downloadable links from general imported HTML", () => {
  const imported = `
    <article>
      <h1>Imported Dispatch</h1>
      <img src="/uploads/cover.jpg" alt="Cover photo">
      <p>Paragraph one with <strong>bold</strong> text.</p>
      <p>Paragraph two.</p>
      <img src="/uploads/gallery.png" alt="Gallery shot">
      <p><a href="/uploads/report.pdf">Annual Report</a></p>
    </article>
  `;

  const parsed = parseSocialPostHtml(imported);
  assert.deepEqual(parsed.topImage, { src: "/uploads/cover.jpg", alt: "Cover photo" });
  assert.deepEqual(parsed.bottomImages, [{ src: "/uploads/gallery.png", alt: "Gallery shot" }]);
  assert.deepEqual(parsed.bottomFiles, [{ href: "/uploads/report.pdf", label: "Annual Report" }]);
  assert.match(parsed.bodyText, /Imported Dispatch/);
  assert.match(parsed.bodyText, /Paragraph one with bold text\./);
  assert.match(parsed.bodyText, /Paragraph two\./);
});

test("deriveSocialMetaDefaults autofills title, description, author, date, image, canonical, and respects manual overrides", () => {
  const siteConfig = {
    baseUrl: "https://example.org",
    jsonLd: {
      author: { name: "Alex Rivera" },
      publisher: { name: "Example Press" },
    },
  };

  const firstPass = deriveSocialMetaDefaults({
    bodyText: "Quiet Trail Notes\nWalking above the fog line with a thermos of tea and a pocket notebook.",
    topImageSrc: "/notizie/trail.webp",
    currentMeta: { type: "WebPage", lang: "en" },
    siteConfig,
    pathname: "/notizie/trail.html",
    today: "2026-12-05",
    edited: {},
  });

  assert.equal(firstPass.title, "Quiet Trail Notes");
  assert.match(firstPass.desc, /^Walking above the fog line/);
  assert.equal(firstPass.authorName, "Alex Rivera");
  assert.equal(firstPass.date, "2026-12-05");
  assert.equal(firstPass.image, "/notizie/trail.webp");
  assert.equal(firstPass.ogImage, "/notizie/trail.webp");
  assert.equal(firstPass.canonical, "https://example.org/notizie/trail.html");
  assert.equal(firstPass.type, "BlogPosting");
  assert.equal(firstPass.twCard, "summary_large_image");

  // Manual overrides stay intact when body updates
  const secondPass = deriveSocialMetaDefaults({
    bodyText: "Changed First Line\nChanged body paragraph.",
    topImageSrc: "",
    currentMeta: {
      ...firstPass,
      title: "Custom Title",
      desc: "Custom description",
      authorName: "Custom Author",
      date: "2026-01-15",
    },
    siteConfig,
    pathname: "/notizie/trail.html",
    today: "2026-12-05",
    edited: { title: true, desc: true, authorName: true, date: true },
  });

  assert.equal(secondPass.title, "Custom Title");
  assert.equal(secondPass.desc, "Custom description");
  assert.equal(secondPass.authorName, "Custom Author");
  assert.equal(secondPass.date, "2026-01-15");
});

test("isSocialImageAsset and deriveFileLabel classify assets cleanly", () => {
  assert.equal(isSocialImageAsset("/assets/2026/hero.webp"), true);
  assert.equal(isSocialImageAsset("/assets/2026/doc.pdf"), false);
  assert.equal(isSocialImageAsset("/blob-url", "image/png"), true);
  assert.equal(deriveFileLabel("/assets/2026/my%20brief.pdf?v=1"), "my brief.pdf");
});
