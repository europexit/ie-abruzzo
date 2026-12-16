/**
 * @file aiPageOps.test.js
 * @description Unit tests for HTML sanitization, block splitting/mutations,
 * role-based tool filtering, and reversible page operations in `aiPageOps.js`.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  sanitizeAiHtmlFragment,
  splitTopLevelHtmlBlocks,
  applyBlockMutationToHtml,
  getAiToolDefinitions,
  buildPageAgentSystemInstruction,
  executePageOperation,
  revertPageOperation,
} from "./aiPageOps.js";

test("sanitizeAiHtmlFragment removes unsafe scripts/handlers while keeping semantic markup", () => {
  const dirty =
    '<section><h2>FAQ</h2><p onclick="alert(1)">Answer</p><a href="javascript:evil()">Bad</a><script>steal()</script><iframe src="https://x"></iframe></section>';
  const clean = sanitizeAiHtmlFragment(dirty);
  assert.ok(!clean.includes("<script"));
  assert.ok(!clean.includes("<iframe"));
  assert.ok(!clean.includes("onclick="));
  assert.ok(clean.includes('href="#"'));
  assert.ok(clean.includes("<h2>FAQ</h2>"));
  assert.ok(clean.includes("<p>Answer</p>"));
});

test("splitTopLevelHtmlBlocks parses nested tags, self-closing elements, and plain text cleanly", () => {
  const html = `
    <h1>Title</h1>
    <section class="intro"><p>Paragraph <strong>bold</strong></p><ul><li>One</li><li>Two</li></ul></section>
    <hr>
    <img src="/a.png" alt="A" />
  `;
  const blocks = splitTopLevelHtmlBlocks(html);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0], "<h1>Title</h1>");
  assert.ok(blocks[1].startsWith('<section class="intro">'));
  assert.ok(blocks[1].endsWith("</section>"));
  assert.equal(blocks[2], "<hr>");
  assert.equal(blocks[3], '<img src="/a.png" alt="A" />');
});

test("applyBlockMutationToHtml handles replace, insert, append, remove, and range checks", () => {
  const initial = "<h1>Heading</h1>\n<p>First</p>";

  const replaced = applyBlockMutationToHtml(initial, {
    action: "replace",
    index: 1,
    html: "<p>Updated paragraph</p>",
  });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.blockCount, 2);
  assert.equal(replaced.html, "<h1>Heading</h1>\n<p>Updated paragraph</p>");

  const insertedAfter = applyBlockMutationToHtml(replaced.html, {
    action: "insert_after",
    index: 0,
    html: "<p>Subtitle</p>",
  });
  assert.equal(insertedAfter.ok, true);
  assert.equal(insertedAfter.blockCount, 3);
  assert.deepEqual(splitTopLevelHtmlBlocks(insertedAfter.html), [
    "<h1>Heading</h1>",
    "<p>Subtitle</p>",
    "<p>Updated paragraph</p>",
  ]);

  const appended = applyBlockMutationToHtml(insertedAfter.html, {
    action: "append",
    html: "<footer>End</footer>",
  });
  assert.equal(appended.ok, true);
  assert.equal(appended.blockCount, 4);

  const removed = applyBlockMutationToHtml(appended.html, {
    action: "remove",
    index: 1,
  });
  assert.equal(removed.ok, true);
  assert.equal(removed.blockCount, 3);

  const outOfRange = applyBlockMutationToHtml(initial, {
    action: "replace",
    index: 9,
    html: "<p>Nope</p>",
  });
  assert.equal(outOfRange.ok, false);
  assert.match(outOfRange.error, /out of range/);
});

test("getAiToolDefinitions gates update_body_source strictly to Admin Mode", () => {
  const editorTools = getAiToolDefinitions({ isAdmin: false }).map((t) => t.name);
  assert.ok(editorTools.includes("get_page_context"));
  assert.ok(editorTools.includes("update_page_block"));
  assert.ok(editorTools.includes("replace_block_editor_html"));
  assert.ok(editorTools.includes("update_page_metadata"));
  assert.ok(!editorTools.includes("update_body_source"));

  const adminTools = getAiToolDefinitions({ isAdmin: true }).map((t) => t.name);
  assert.ok(adminTools.includes("update_body_source"));
});

test("buildPageAgentSystemInstruction embeds custom instructions, role-filtered skills, and page context JSON", () => {
  const instr = buildPageAgentSystemInstruction(
    {
      pathname: "/docs/guide.html",
      role: "editor",
      hasBlockEditor: true,
      metadata: { title: "Guide", desc: "A guide" },
      blocks: [{ index: 0, tag: "h1", html: "<h1>Guide</h1>" }],
    },
    {
      customSystemPrompt: "Write in plain English.",
      includePageContext: true,
      activeSkills: [
        {
          id: "editor-skill",
          name: "Editor Style",
          instructions: "Keep headings concise.",
          roles: ["editor", "admin"],
          enabled: true,
        },
        {
          id: "admin-only-skill",
          name: "Admin HTML",
          instructions: "Admin-only directive.",
          roles: ["admin"],
          enabled: true,
        },
        {
          id: "inactive-skill",
          name: "Disabled Rule",
          instructions: "Should not appear.",
          roles: ["editor"],
          enabled: false,
        },
      ],
    }
  );

  assert.match(instr, /Active Declarative Skills:/);
  assert.match(instr, /### Skill: Editor Style\nKeep headings concise\./);
  assert.doesNotMatch(instr, /Admin-only directive\./);
  assert.doesNotMatch(instr, /Should not appear\./);
  assert.match(instr, /Write in plain English\./);
  assert.match(instr, /\/docs\/guide\.html/);
  assert.match(instr, /<h1>Guide<\/h1>/);

  const customCfgInstr = buildPageAgentSystemInstruction(
    {
      pathname: "/about.html",
      role: "admin",
      hasBlockEditor: false,
      metadata: { title: "About", desc: "" },
      blocks: [],
    },
    {
      includePageContext: true,
      siteConfig: {
        systemFolder: "custom-cms",
        sitemap: { path: "/nav-map.html" },
      },
      activeSkills: [
        {
          id: "woosh-page-refactor",
          name: "Refactor Webpage to WOOSH",
          instructions:
            '<script type="module" src="{{SYSTEM_ROOT}}/woosh.js"></script><a href="{{SITEMAP_PATH}}">Map</a>',
          roles: ["editor", "admin"],
          enabled: true,
        },
      ],
    }
  );
  assert.match(customCfgInstr, /\/custom-cms\/woosh\.js/);
  assert.match(customCfgInstr, /href="\/nav-map\.html"/);
  assert.doesNotMatch(customCfgInstr, /\{\{SYSTEM_ROOT\}\}/);
  assert.doesNotMatch(customCfgInstr, /_WOOSH_/);
});

test("executePageOperation and revertPageOperation update and restore mock <block-editor>", async () => {
  let snapshotCount = 0;
  let dispatchedInput = 0;
  const mockBlockEditor = {
    value: "<h1>Initial</h1>\n<p>Original body</p>",
    pushSnapshot() {
      snapshotCount += 1;
    },
    dispatchEvent() {
      dispatchedInput += 1;
    },
  };

  const mockDoc = {
    getElementById(id) {
      return id === "woosh-editable-content" ? mockBlockEditor : null;
    },
    querySelector() {
      return mockBlockEditor;
    },
  };

  const op = await executePageOperation(
    "update_page_block",
    { action: "replace", index: 1, html: "<p>Edited by AI</p><script>bad()</script>" },
    { doc: mockDoc }
  );
  assert.equal(op.ok, true);
  assert.equal(op.mutated, true);
  assert.equal(snapshotCount, 1);
  assert.equal(dispatchedInput, 1);
  assert.equal(mockBlockEditor.value, "<h1>Initial</h1>\n<p>Edited by AI</p>");

  const rev = await revertPageOperation(op.revertRecord, { doc: mockDoc });
  assert.equal(rev.ok, true);
  assert.equal(snapshotCount, 2);
  assert.equal(mockBlockEditor.value, "<h1>Initial</h1>\n<p>Original body</p>");

  // Non-admin update_body_source is refused cleanly
  const deniedBody = await executePageOperation(
    "update_body_source",
    { html: "<main>Full</main>" },
    { doc: mockDoc }
  );
  assert.equal(deniedBody.ok, false);
  assert.match(deniedBody.error, /Admin Mode/);
});
