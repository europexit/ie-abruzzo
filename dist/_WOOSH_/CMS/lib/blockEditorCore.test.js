import test from "node:test";
import assert from "node:assert/strict";

import {
  detectIndentUnit,
  stripBlockIndentation,
  applyBlockIndentation,
  applyTabIndent,
  applyNewlineAutoIndent,
  findEditableLink,
  buildLinkMarkup,
  findEditableImage,
  buildImageMarkup,
} from "./blockEditorCore.js";

test("detectIndentUnit detects tabs, 2-space, and 4-space indentation", () => {
  assert.equal(detectIndentUnit("    <p>Hi</p>\n        <span>Ok</span>"), "    ");
  assert.equal(detectIndentUnit("  <p>Hi</p>\n    <span>Ok</span>"), "  ");
  assert.equal(detectIndentUnit("\t<p>Hi</p>\n\t\t<span>Ok</span>"), "\t");
  assert.equal(detectIndentUnit("plain text"), "    ");
});

test("stripBlockIndentation and applyBlockIndentation round-trip multiline indented HTML", () => {
  const raw = "\n    <div>\n        <p>Hello</p>\n    </div>\n    ";
  const { text, indentState } = stripBlockIndentation(raw);

  assert.equal(text, "<div>\n    <p>Hello</p>\n</div>");
  assert.equal(indentState.indent, "    ");
  assert.equal(indentState.indentUnit, "    ");
  assert.equal(indentState.prefixNewline, true);
  assert.equal(indentState.suffixNewline, true);
  assert.equal(indentState.suffixIndent, "    ");

  const restored = applyBlockIndentation(text, indentState);
  assert.equal(restored, raw);
});

test("stripBlockIndentation handles inline first line with indented subsequent lines", () => {
  const raw = "First line\n    Second line\n        Nested line";
  const { text, indentState } = stripBlockIndentation(raw);

  assert.equal(text, "First line\nSecond line\n    Nested line");
  assert.equal(indentState.firstLineInline, true);
  assert.equal(indentState.indent, "    ");

  const restored = applyBlockIndentation(text, indentState);
  assert.equal(restored, raw);
});

test("applyBlockIndentation protects <pre> and <textarea> inner whitespace from re-indentation", () => {
  const raw = [
    "",
    "    <p>Intro</p>",
    "    <pre><code>function demo() {",
    "return 42;",
    "  }</code></pre>",
    "    <p>Outro</p>",
    "    ",
  ].join("\n");

  const { text, indentState } = stripBlockIndentation(raw);
  assert.equal(indentState.indent, "    ");
  assert.equal(
    text,
    [
      "<p>Intro</p>",
      "<pre><code>function demo() {",
      "return 42;",
      "  }</code></pre>",
      "<p>Outro</p>",
    ].join("\n")
  );

  const restored = applyBlockIndentation(text, indentState);
  assert.equal(restored, raw);
});

test("applyBlockIndentation uses parent contextIndent only when block becomes multiline", () => {
  const ctx = { baseIndent: "    ", indentUnit: "  ", isRawElement: false };
  assert.equal(applyBlockIndentation("  Single line  ", null, ctx), "Single line");
  assert.equal(
    applyBlockIndentation("Line 1\nLine 2", null, ctx),
    "\n      Line 1\n      Line 2\n    "
  );

  const rawCtx = { baseIndent: "", indentUnit: "    ", isRawElement: true };
  assert.equal(applyBlockIndentation("  keep\n    verbatim", null, rawCtx), "  keep\n    verbatim");
});

test("applyTabIndent indents and outdents collapsed carets and multi-line selections", () => {
  // Collapsed caret inserts indent unit
  const single = applyTabIndent("hello", 2, 2, "  ", false);
  assert.equal(single.value, "he  llo");
  assert.equal(single.selectionStart, 4);
  assert.equal(single.selectionEnd, 4);

  // Multiline selection spanning a and b (indices 0..3) indents only selected lines
  const multi = applyTabIndent("a\nb\n\nc", 0, 3, "  ", false);
  assert.equal(multi.value, "  a\n  b\n\nc");
  assert.equal(multi.selectionStart, 0);
  assert.equal(multi.selectionEnd, 7);

  // Shift+Tab outdents touched lines
  const out = applyTabIndent("    one\n    two", 2, 12, "  ", true);
  assert.equal(out.value, "  one\n  two");
  assert.equal(out.selectionStart, 0);
  assert.equal(out.selectionEnd, 8);
});

test("applyNewlineAutoIndent preserves leading whitespace on newline", () => {
  const res = applyNewlineAutoIndent("    <li>One", 11, 11);
  assert.equal(res.value, "    <li>One\n    ");
  assert.equal(res.selectionStart, 16);
  assert.equal(res.selectionEnd, 16);

  const tabbed = applyNewlineAutoIndent("\t\titem", 6, 6);
  assert.equal(tabbed.value, "\t\titem\n\t\t");
  assert.equal(tabbed.selectionStart, 9);
});

test("findEditableLink and buildLinkMarkup handle arbitrary attribute order, single quotes, and nested HTML", () => {
  const html = `<p>See <a class="cta" href='/first' target="_blank"><b>Docs</b></a> or <a href="https://two.test">Two</a>.</p>`;

  // Caret inside second link picks second link
  const secondStart = html.indexOf("https://two.test");
  const second = findEditableLink(html, "html", secondStart, secondStart);
  assert.equal(second.href, "https://two.test");
  assert.equal(second.text, "Two");

  // Caret at start falls back to first link (even with class before href and nested <b>)
  const first = findEditableLink(html, "html", 0, 0);
  assert.equal(first.href, "/first");
  assert.equal(first.text, "Docs");

  // Updating URL preserves class, target, and nested <b> when text is unchanged
  const rebuilt = buildLinkMarkup(first, { url: "/guides", text: "Docs" }, "html");
  assert.equal(rebuilt, `<a href="/guides" class="cta" target="_blank"><b>Docs</b></a>`);

  // Markdown mode ignores ![alt](src) images and finds [label](url)
  const md = `![logo](/logo.png) and [Home](https://example.com)`;
  const mdLink = findEditableLink(md, "markdown", 0, 0);
  assert.equal(mdLink.text, "Home");
  assert.equal(mdLink.href, "https://example.com");
  assert.equal(buildLinkMarkup(mdLink, { url: "/about", text: "About" }, "markdown"), "[About](/about)");
});

test("findEditableImage and buildImageMarkup handle reordered attributes and Markdown images", () => {
  const html = `<figure><img loading="lazy" alt='Hero banner' src="/img/hero.jpg" width="800"></figure>`;
  const img = findEditableImage(html, "html", 0, 0);
  assert.equal(img.src, "/img/hero.jpg");
  assert.equal(img.alt, "Hero banner");
  assert.equal(img.width, "800");

  const rebuilt = buildImageMarkup(img, { src: "/img/v2.jpg", alt: "Updated", width: "960" }, "html");
  assert.equal(rebuilt, `<img src="/img/v2.jpg" alt="Updated" width="960" loading="lazy">`);

  const md = `Intro ![Cover](/cover.png) outro`;
  const mdImg = findEditableImage(md, "markdown", 0, 0);
  assert.equal(mdImg.src, "/cover.png");
  assert.equal(mdImg.alt, "Cover");
  assert.equal(buildImageMarkup(mdImg, { src: "/next.png", alt: "Next" }, "markdown"), "![Next](/next.png)");
});
