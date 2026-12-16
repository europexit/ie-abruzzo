/**
 * @file aiSkillStore.test.js
 * @description Unit tests for AI skill storage, Markdown (`SKILL.md`) and JSON bundle
 * import/export parsing & serialization, role filtering, and prompt token estimates.
 * @license AGPL-3.0-only
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AI_SKILL_EXPORT_FORMAT,
  STARTER_AI_SKILLS,
  slugifySkillId,
  normalizeSkillRoles,
  normalizeAiSkill,
  estimateSkillTokens,
  getActiveSkillsForRole,
  loadAiSkills,
  saveAiSkills,
  upsertAiSkill,
  deleteAiSkill,
  toggleAiSkill,
  restoreStarterAiSkills,
  importAiSkills,
  parseSkillMarkdown,
  serializeSkillMarkdown,
  serializeSkillsExportJson,
  parseSkillsImportPayload,
  resolveSkillTemplateVars,
} from "./aiSkillStore.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

test("slugifySkillId and normalizeSkillRoles handle malformed or missing inputs cleanly", () => {
  assert.equal(slugifySkillId("  SEO & Schema Auditor! "), "seo-schema-auditor");
  assert.equal(slugifySkillId("!!!", "fallback-id"), "fallback-id");

  assert.deepEqual(normalizeSkillRoles("social, admin"), ["social", "admin"]);
  assert.deepEqual(normalizeSkillRoles("[editor, invalid, social]"), ["editor", "social"]);
  assert.deepEqual(normalizeSkillRoles([]), ["social", "editor", "admin"]);
});

test("aiSkillStore seeds inactive starter skills once and persists CRUD & toggles", () => {
  const storage = createMemoryStorage();

  const initial = loadAiSkills(storage);
  assert.equal(initial.length, STARTER_AI_SKILLS.length);
  assert.equal(initial.every((s) => s.enabled === false), true);

  const toggled = toggleAiSkill("seo-schema-auditor", true, storage);
  assert.equal(toggled.find((s) => s.id === "seo-schema-auditor")?.enabled, true);

  const { skill: created } = upsertAiSkill(
    {
      name: "Accessibility Audit",
      description: "Check heading hierarchy and alt text.",
      instructions: "Ensure every <img> has descriptive alt text and headings do not skip levels.",
      starterPrompt: "Audit page accessibility.",
      roles: ["editor", "admin"],
      enabled: true,
    },
    { storageOverride: storage }
  );
  assert.equal(created.id, "accessibility-audit");
  assert.equal(created.enabled, true);

  const editorActive = getActiveSkillsForRole(loadAiSkills(storage), "editor");
  assert.deepEqual(
    editorActive.map((s) => s.id),
    ["seo-schema-auditor", "accessibility-audit"]
  );

  // Social mode must exclude editor/admin-only skills
  const socialActive = getActiveSkillsForRole(loadAiSkills(storage), "social");
  assert.deepEqual(socialActive, []);

  // Delete everything explicitly -> loadAiSkills should stay empty rather than re-seeding unexpectedly
  for (const s of loadAiSkills(storage)) {
    deleteAiSkill(s.id, storage);
  }
  assert.deepEqual(loadAiSkills(storage), []);

  const restored = restoreStarterAiSkills(storage);
  assert.equal(restored.restoredCount, STARTER_AI_SKILLS.length);
  assert.equal(restored.skills.length, STARTER_AI_SKILLS.length);
});

test("Markdown (SKILL.md) and JSON export/import round-trip cleanly", () => {
  const skill = normalizeAiSkill({
    id: "brand-voice",
    name: "Brand Voice",
    description: "Short, direct prose.",
    roles: ["social", "editor"],
    starterPrompt: "Rewrite the lead paragraph in brand voice.",
    instructions: "Use active voice.\nKeep sentences under 20 words.",
    enabled: true,
  });

  const md = serializeSkillMarkdown(skill);
  assert.match(md, /^---\n/);
  assert.match(md, /id: brand-voice/);
  assert.match(md, /roles: \[social, editor\]/);

  const parsedMd = parseSkillMarkdown(md);
  assert.equal(parsedMd.id, "brand-voice");
  assert.equal(parsedMd.name, "Brand Voice");
  assert.equal(parsedMd.description, "Short, direct prose.");
  assert.deepEqual(parsedMd.roles, ["social", "editor"]);
  assert.equal(parsedMd.starterPrompt, "Rewrite the lead paragraph in brand voice.");
  assert.equal(parsedMd.instructions, "Use active voice.\nKeep sentences under 20 words.");
  assert.equal(parsedMd.enabled, true);

  // Plain Markdown without frontmatter extracts H1 / filename fallback
  const plainMd = parseSkillMarkdown("# Table Formatter\n\nUse semantic <table> with <thead> and <tbody>.");
  assert.equal(plainMd.id, "table-formatter");
  assert.equal(plainMd.name, "Table Formatter");
  assert.match(plainMd.instructions, /semantic <table>/);

  // JSON bundle export & import defaults incoming skills to inactive unless activate: true
  const bundleJson = serializeSkillsExportJson([skill, plainMd]);
  const bundleObj = JSON.parse(bundleJson);
  assert.equal(bundleObj.format, AI_SKILL_EXPORT_FORMAT);
  assert.equal(bundleObj.skills.length, 2);

  const parsedBundle = parseSkillsImportPayload(bundleJson, { filename: "bundle.json" });
  assert.equal(parsedBundle.length, 2);

  const storage = createMemoryStorage();
  saveAiSkills([], storage);
  const res = importAiSkills(parsedBundle, { activate: false, storageOverride: storage });
  assert.equal(res.addedCount, 2);
  assert.equal(res.updatedCount, 0);
  assert.equal(res.skills.every((s) => s.enabled === false), true);

  // Re-import with activation
  const resActive = importAiSkills([skill], { activate: true, storageOverride: storage });
  assert.equal(resActive.addedCount, 0);
  assert.equal(resActive.updatedCount, 1);
  assert.equal(resActive.skills.find((s) => s.id === "brand-voice")?.enabled, true);
});

test("estimateSkillTokens computes enabled and single-skill budgets accurately", () => {
  const est = estimateSkillTokens([
    { instructions: "12345678", enabled: true },
    { instructions: "123456789012", enabled: false },
  ], { onlyEnabled: true });
  assert.equal(est.chars, 8);
  assert.equal(est.tokens, 2);

  assert.throws(() => parseSkillMarkdown("   "), /empty/i);
  assert.throws(() => parseSkillsImportPayload("{bad json", { filename: "x.json" }), /Invalid JSON/i);
});

test("woosh-page-refactor skill file matches built-in starter and stays compact for 8B models", () => {
  const starter = STARTER_AI_SKILLS.find((s) => s.id === "woosh-page-refactor");
  assert.ok(starter, "woosh-page-refactor should exist in STARTER_AI_SKILLS");
  assert.deepEqual(starter.roles, ["editor", "admin"]);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const skillMdPath = path.resolve(here, "../skills/woosh-page-refactor.md");
  const mdText = fs.readFileSync(skillMdPath, "utf8");
  const parsed = parseSkillMarkdown(mdText);

  assert.equal(parsed.id, starter.id);
  assert.equal(parsed.name, starter.name);
  assert.deepEqual(parsed.roles, starter.roles);
  assert.equal(parsed.starterPrompt, starter.starterPrompt);
  assert.equal(parsed.instructions, starter.instructions);
  assert.doesNotMatch(parsed.instructions, /_WOOSH_/);
  assert.match(parsed.instructions, /\{\{SYSTEM_ROOT\}\}\/woosh\.js/);
  assert.match(parsed.instructions, /\{\{SITEMAP_PATH\}\}/);

  const expanded = resolveSkillTemplateVars(parsed.instructions, {
    systemFolder: "cms-core",
    systemRoot: "/cms-core",
    sitemapPath: "/site-map.html",
  });
  assert.match(expanded, /\/cms-core\/woosh\.js/);
  assert.match(expanded, /\/cms-core\/site\/assets\/nav\.html/);
  assert.match(expanded, /href="\/site-map\.html"/);
  assert.doesNotMatch(expanded, /\{\{/);
  assert.doesNotMatch(expanded, /_WOOSH_/);

  const budget = estimateSkillTokens(parsed.instructions);
  assert.ok(budget.tokens > 100 && budget.tokens <= 550, `Expected compact 8B budget, got ${budget.tokens} tokens`);
});
