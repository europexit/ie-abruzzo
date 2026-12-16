/**
 * @file aiSkillStore.js
 * @module woosh/cms/lib/aiSkillStore
 * @description Browser localStorage store, Markdown (`SKILL.md`) / JSON parser & serializer,
 * role-aware filtering, and prompt token estimator for WOOSH CMS AI Skills.
 *
 * Skills are strictly declarative instruction packs (system rules + optional starter prompts)
 * and never register executable JavaScript or bypass HTML sanitization / CMS role boundaries.
 *
 * @license AGPL-3.0-only
 */

import { getWooshLocalStore } from "../../lib/nsstore.js";

export const AI_SKILLS_STORAGE_KEY = "aiSkills";
export const AI_SKILLS_CHANGED_EVENT = "woosh:ai-skills-changed";
export const AI_SKILL_EXPORT_FORMAT = "woosh-ai-skills-v1";
export const AI_SKILL_VALID_ROLES = Object.freeze(["social", "editor", "admin"]);
export const AI_SKILL_MAX_INSTRUCTIONS_CHARS = 24000;
export const AI_SKILL_MAX_BUNDLE_COUNT = 50;
export const AI_SKILL_WARN_TOKENS = 2000;

export const STARTER_AI_SKILLS = Object.freeze([
  {
    id: "concise-editorial",
    name: "Concise Editorial Style",
    description: "Sharp, scannable semantic HTML5 copy in active voice without marketing filler.",
    instructions: [
      "Follow concise editorial standards when drafting or editing page blocks:",
      "- Use active voice and keep paragraphs to 2-3 clear sentences.",
      "- Break dense sections into scannable <h2>/<h3> headings, bullet lists, or comparison tables.",
      "- Preserve existing custom CSS classes and interactive Web Components unless asked to replace them.",
      "- Avoid generic superlatives and filler introductions.",
    ].join("\n"),
    starterPrompt: "Tighten the current page copy for clarity, active voice, and scannable semantic headings.",
    roles: ["social", "editor", "admin"],
    enabled: false,
    source: "builtin",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "seo-schema-auditor",
    name: "SEO & Schema Auditor",
    description: "Optimizes <title>, 120-160 char meta descriptions, OpenGraph fields, and heading hierarchy.",
    instructions: [
      "Audit and improve search & social metadata cleanly:",
      "- Aim for concise document <title> (~50-60 chars) and meta description (~120-160 chars) summarizing real page value.",
      "- Keep ogTitle and ogDesc aligned with the page topic and verify a single clear primary heading.",
      "- Apply metadata changes via `update_page_metadata` so Schema.org JSON-LD stays synchronized.",
    ].join("\n"),
    starterPrompt: "Audit this page's heading hierarchy, title, meta description, and OpenGraph tags, then apply SEO improvements.",
    roles: ["editor", "admin"],
    enabled: false,
    source: "builtin",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "social-post-composer",
    name: "Social Post Composer",
    description: "Shapes concise lead summaries and announcement copy suited to Social Mode editing.",
    instructions: [
      "Write clear announcement and social-friendly page sections:",
      "- Lead with the key takeaway or event/update summary in the opening block.",
      "- Include crisp, action-oriented links and clear dates when relevant.",
      "- Keep markup lightweight (<section>, <h2>, <p>, <ul>) without altering site navigation or layout Chrome.",
    ].join("\n"),
    starterPrompt: "Draft a crisp announcement block at the top of the page summarizing the latest update.",
    roles: ["social", "editor", "admin"],
    enabled: false,
    source: "builtin",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "woosh-page-refactor",
    name: "Refactor Webpage to WOOSH",
    description: "Convert a normal HTML5 webpage to use WOOSH navigation (<site-menu>, breadcrumbs) and editing (<block-editor>), tuned for small 8B models.",
    instructions: [
      "Task: Convert an ordinary HTML5 webpage so it uses WOOSH for navigation and editing.",
      "Preserve ALL original page text, headings, links, images, and CSS. Do NOT invent new copy.",
      "Active WOOSH system root: `{{SYSTEM_ROOT}}` · Configured sitemap: `{{SITEMAP_PATH}}` (if unexpanded outside WOOSH, use the site's configured system folder, e.g. from `<script src=\".../woosh.js\">`).",
      "",
      "Follow these 4 steps in order:",
      "",
      "1. ENTRY SCRIPT (full HTML output only):",
      "   Put this single tag inside <head>:",
      '   <script type="module" src="{{SYSTEM_ROOT}}/woosh.js"></script>',
      "",
      "2. NAVIGATION:",
      "   - Inside <nav>, choose ONE:",
      "     A) Keep existing menu links by wrapping them in <site-menu>...</site-menu> (for flat <a> links).",
      '     B) Or replace duplicated header nav with <include-html src="{{SYSTEM_ROOT}}/site/assets/nav.html" shadow="none"></include-html>.',
      '   - Add static fallback inside <nav>: <noscript><a href="{{SITEMAP_PATH}}">Sitemap</a></noscript>',
      '   - Add parent link in <head> (or call `update_page_metadata` with `up: "/"`):',
      '     <link rel="up" href="/" title="Home">',
      "   - Add breadcrumbs above main content: <p><jsonld-breadcrumblist></jsonld-breadcrumblist></p>",
      "",
      "3. EDITABLE CONTENT:",
      "   - Wrap ONLY the main editable page content in:",
      '     <block-editor id="woosh-editable-content">',
      "       <!-- original main content here -->",
      "     </block-editor>",
      "   - Keep <header>, <nav>, <aside>, and <footer> OUTSIDE <block-editor>.",
      "   - If a <form> exists, add `data-woosh-form` attribute to `<form>`.",
      "",
      "4. OUTPUT MODE:",
      "   - If HTML was pasted in chat or full HTML was requested: output one complete HTML5 document.",
      "   - If editing the live WOOSH page with tools: call `update_body_source` (Admin Mode) for steps 2-3, or `replace_block_editor_html` for content blocks, then `update_page_metadata` for `up`/`title`/`desc`. Summarize changes in 3 short bullets.",
      "",
      "STRICT RULES FOR SMALL MODELS:",
      "- Never put <script> inside <body> or <block-editor>.",
      "- Never invent custom attributes on <block-editor> or <site-menu>.",
      "- Always keep existing `class`, `id`, `href`, and `src` attributes intact.",
    ].join("\n"),
    starterPrompt: "Refactor this webpage to use WOOSH for navigation (<site-menu>, breadcrumbs) and editing (<block-editor>).",
    roles: ["editor", "admin"],
    enabled: false,
    source: "builtin",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
]);

function stripControlChars(str) {
  return String(str ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

/**
 * Generates a safe, URL/ID-friendly slug from an arbitrary skill name or ID.
 * @param {unknown} raw
 * @param {string} [fallback="custom-skill"]
 * @returns {string}
 */
export function slugifySkillId(raw, fallback = "custom-skill") {
  const slug = stripControlChars(raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || fallback;
}

/**
 * Normalizes a role list against `AI_SKILL_VALID_ROLES`.
 * Empty input defaults to all three roles so imported skills work everywhere unless scoped.
 * @param {unknown} rawRoles
 * @returns {Array<"social"|"editor"|"admin">}
 */
export function normalizeSkillRoles(rawRoles) {
  let list = [];
  if (Array.isArray(rawRoles)) {
    list = rawRoles;
  } else if (typeof rawRoles === "string") {
    const cleaned = rawRoles.trim().replace(/^\[|\]$/g, "");
    list = cleaned ? cleaned.split(/[\s,;]+/) : [];
  }
  const normalized = [];
  for (const item of list) {
    const role = String(item || "").trim().toLowerCase().replace(/^["']|["']$/g, "");
    if (AI_SKILL_VALID_ROLES.includes(role) && !normalized.includes(role)) {
      normalized.push(role);
    }
  }
  return normalized.length > 0 ? normalized : [...AI_SKILL_VALID_ROLES];
}

/**
 * Normalizes a single skill record and enforces declarative length caps.
 * @param {Record<string, unknown>} raw
 * @param {{ forceEnabled?: boolean, fallbackSource?: string }} [opts={}]
 * @returns {object}
 */
export function normalizeAiSkill(raw, opts = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawName = stripControlChars(src.name ?? src.title ?? "").trim();
  const rawId = stripControlChars(src.id ?? "").trim();
  const name = (rawName || rawId || "Untitled Skill").slice(0, 120);
  const id = slugifySkillId(rawId || name, "custom-skill");
  const description = stripControlChars(src.description ?? src.desc ?? "")
    .trim()
    .slice(0, 280);
  const instructions = stripControlChars(src.instructions ?? src.prompt ?? src.body ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, AI_SKILL_MAX_INSTRUCTIONS_CHARS);
  const starterPrompt = stripControlChars(src.starterPrompt ?? src.starter_prompt ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, 1000);
  const roles = normalizeSkillRoles(src.roles);
  const enabled =
    typeof opts.forceEnabled === "boolean" ? opts.forceEnabled : Boolean(src.enabled);
  const source =
    src.source === "builtin" || src.source === "imported" || src.source === "custom"
      ? src.source
      : opts.fallbackSource || "custom";
  const updatedAt =
    typeof src.updatedAt === "string" && src.updatedAt.trim()
      ? src.updatedAt.trim()
      : new Date().toISOString();

  return {
    id,
    name,
    description,
    instructions,
    starterPrompt,
    roles,
    enabled,
    source,
    updatedAt,
  };
}

/**
 * Estimates character and rough token count (`~4 chars/token`) for skill instructions or skill arrays.
 * @param {string|Array<{ instructions?: string, enabled?: boolean }>} input
 * @param {{ onlyEnabled?: boolean }} [opts={}]
 * @returns {{ chars: number, tokens: number }}
 */
export function estimateSkillTokens(input, opts = {}) {
  let text = "";
  if (typeof input === "string") {
    text = input;
  } else if (Array.isArray(input)) {
    text = input
      .filter((s) => (opts.onlyEnabled ? Boolean(s?.enabled) : true))
      .map((s) => String(s?.instructions || ""))
      .join("\n\n");
  }
  const chars = text.trim().length;
  const tokens = chars === 0 ? 0 : Math.ceil(chars / 4);
  return { chars, tokens };
}

/**
 * Expands dynamic site-configuration placeholders inside declarative skill instructions.
 * Supports `{{SYSTEM_ROOT}}`, `{{WOOSH_SYSTEM_ROOT}}`, `{{SYSTEM_FOLDER}}`,
 * `{{WOOSH_SYSTEM_FOLDER}}`, `{{SITEMAP_PATH}}`, and `{{WOOSH_SITEMAP_PATH}}`.
 *
 * @param {string} text
 * @param {{ systemRoot?: string, systemFolder?: string, sitemapPath?: string }} [vars={}]
 * @returns {string}
 */
export function resolveSkillTemplateVars(text, vars = {}) {
  const raw = String(text ?? "");
  if (!raw || !raw.includes("{{")) return raw;

  const cleanFolder = String(vars.systemFolder || "_WOOSH_")
    .trim()
    .replace(/^\/+|\/+$/g, "") || "_WOOSH_";
  const cleanRoot = String(vars.systemRoot || `/${cleanFolder}`)
    .trim()
    .replace(/\/+$/, "") || `/${cleanFolder}`;
  const cleanSitemap = String(vars.sitemapPath || "/sitemap.html").trim() || "/sitemap.html";

  return raw
    .replace(/\{\{\s*(?:WOOSH_)?SYSTEM_ROOT\s*\}\}/gi, cleanRoot)
    .replace(/\{\{\s*(?:WOOSH_)?SYSTEM_FOLDER\s*\}\}/gi, cleanFolder)
    .replace(/\{\{\s*(?:WOOSH_)?SITEMAP_PATH\s*\}\}/gi, cleanSitemap);
}

/**
 * Filters skills to those currently enabled and permitted for the active CMS edit role.
 * @param {Array<ReturnType<typeof normalizeAiSkill>>} skills
 * @param {string} [role="editor"]
 * @returns {Array<ReturnType<typeof normalizeAiSkill>>}
 */
export function getActiveSkillsForRole(skills = [], role = "editor") {
  const cleanRole = String(role || "editor").trim().toLowerCase();
  return (Array.isArray(skills) ? skills : []).filter((skill) => {
    if (!skill || !skill.enabled) return false;
    if (!String(skill.instructions || "").trim()) return false;
    const roles = normalizeSkillRoles(skill.roles);
    return !cleanRole || roles.includes(cleanRole);
  });
}

function getStore(storageOverride = null) {
  if (storageOverride) {
    return {
      hasItem(key) {
        return (
          storageOverride.getItem(`woosh.${key}`) !== null ||
          storageOverride.getItem(key) !== null
        );
      },
      getItem(key) {
        const raw = storageOverride.getItem(`woosh.${key}`) ?? storageOverride.getItem(key);
        if (!raw) return null;
        try {
          return JSON.parse(raw);
        } catch {
          return raw;
        }
      },
      setItem(key, val) {
        storageOverride.setItem(`woosh.${key}`, JSON.stringify(val));
      },
    };
  }
  return getWooshLocalStore("woosh");
}

function dispatchSkillsChanged(skills) {
  if (typeof document !== "undefined" && typeof CustomEvent === "function") {
    document.dispatchEvent(
      new CustomEvent(AI_SKILLS_CHANGED_EVENT, {
        bubbles: true,
        composed: true,
        detail: { skills },
      })
    );
  }
}

function dedupeSkillList(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const norm = normalizeAiSkill(item);
    if (!norm.instructions) continue;
    let uniqueId = norm.id;
    let suffix = 2;
    while (seen.has(uniqueId)) {
      uniqueId = `${norm.id.slice(0, 56)}-${suffix}`;
      suffix += 1;
    }
    seen.add(uniqueId);
    out.push({ ...norm, id: uniqueId });
  }
  return out.slice(0, AI_SKILL_MAX_BUNDLE_COUNT);
}

/**
 * Loads stored AI skills from `woosh.aiSkills` (seeding inactive starter skills on first visit).
 * @param {Pick<Storage, "getItem">|null} [storageOverride=null]
 * @returns {Array<ReturnType<typeof normalizeAiSkill>>}
 */
export function loadAiSkills(storageOverride = null) {
  try {
    const store = getStore(storageOverride);
    const initialized =
      typeof store.hasItem === "function"
        ? store.hasItem(AI_SKILLS_STORAGE_KEY)
        : store.getItem(AI_SKILLS_STORAGE_KEY) !== null;
    if (!initialized) {
      return STARTER_AI_SKILLS.map((s) => normalizeAiSkill(s));
    }
    const parsed = store.getItem(AI_SKILLS_STORAGE_KEY);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return dedupeSkillList(parsed);
  } catch {
    return STARTER_AI_SKILLS.map((s) => normalizeAiSkill(s));
  }
}

/**
 * Persists the complete AI skills array to `woosh.aiSkills` and notifies open AI Panels.
 * @param {Array<Record<string, unknown>>} skills
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storageOverride=null]
 * @returns {Array<ReturnType<typeof normalizeAiSkill>>}
 */
export function saveAiSkills(skills, storageOverride = null) {
  const normalized = dedupeSkillList(Array.isArray(skills) ? skills : []);
  try {
    getStore(storageOverride).setItem(AI_SKILLS_STORAGE_KEY, normalized);
  } catch {}
  dispatchSkillsChanged(normalized);
  return normalized;
}

/**
 * Creates or updates a single skill by `id` (or `previousId` when renaming IDs).
 * @param {Record<string, unknown>} skillInput
 * @param {{ previousId?: string|null, storageOverride?: Pick<Storage, "getItem"|"setItem">|null }} [opts={}]
 * @returns {{ skills: Array<ReturnType<typeof normalizeAiSkill>>, skill: ReturnType<typeof normalizeAiSkill> }}
 */
export function upsertAiSkill(skillInput, opts = {}) {
  const { previousId = null, storageOverride = null } = opts;
  const current = loadAiSkills(storageOverride);
  const normalized = normalizeAiSkill({
    ...skillInput,
    updatedAt: new Date().toISOString(),
  });
  if (!normalized.instructions) {
    throw new Error("Skill instructions cannot be empty.");
  }

  const targetId = previousId ? slugifySkillId(previousId) : normalized.id;
  const idx = current.findIndex((s) => s.id === targetId || s.id === normalized.id);
  const next = [...current];
  if (idx >= 0) {
    next[idx] = normalized;
  } else {
    next.push(normalized);
  }
  const saved = saveAiSkills(next, storageOverride);
  const savedSkill = saved.find((s) => s.id === normalized.id) || normalized;
  return { skills: saved, skill: savedSkill };
}

/**
 * Deletes a skill by ID.
 * @param {string} id
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storageOverride=null]
 * @returns {Array<ReturnType<typeof normalizeAiSkill>>}
 */
export function deleteAiSkill(id, storageOverride = null) {
  const targetId = slugifySkillId(id, "");
  const current = loadAiSkills(storageOverride);
  const next = current.filter((s) => s.id !== targetId);
  return saveAiSkills(next, storageOverride);
}

/**
 * Toggles or explicitly sets `enabled` state for a skill by ID.
 * @param {string} id
 * @param {boolean} [enabled]
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storageOverride=null]
 * @returns {Array<ReturnType<typeof normalizeAiSkill>>}
 */
export function toggleAiSkill(id, enabled = undefined, storageOverride = null) {
  const targetId = slugifySkillId(id, "");
  const current = loadAiSkills(storageOverride);
  const next = current.map((s) => {
    if (s.id !== targetId) return s;
    const nextEnabled = typeof enabled === "boolean" ? enabled : !s.enabled;
    return { ...s, enabled: nextEnabled, updatedAt: new Date().toISOString() };
  });
  return saveAiSkills(next, storageOverride);
}

/**
 * Re-adds any missing built-in starter skills without overwriting existing skills.
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storageOverride=null]
 * @returns {{ skills: Array<ReturnType<typeof normalizeAiSkill>>, restoredCount: number }}
 */
export function restoreStarterAiSkills(storageOverride = null) {
  const current = loadAiSkills(storageOverride);
  const existingIds = new Set(current.map((s) => s.id));
  const additions = STARTER_AI_SKILLS.filter((s) => !existingIds.has(s.id)).map((s) =>
    normalizeAiSkill(s)
  );
  const saved = additions.length > 0 ? saveAiSkills([...current, ...additions], storageOverride) : current;
  return { skills: saved, restoredCount: additions.length };
}

/**
 * Merges imported skills into storage, updating matching IDs or appending new entries.
 * By default imports keep skills inactive (`activate = false`) unless explicitly requested.
 *
 * @param {Array<Record<string, unknown>>} incomingSkills
 * @param {{ activate?: boolean, storageOverride?: Pick<Storage, "getItem"|"setItem">|null }} [opts={}]
 * @returns {{ skills: Array<ReturnType<typeof normalizeAiSkill>>, addedCount: number, updatedCount: number }}
 */
export function importAiSkills(incomingSkills, opts = {}) {
  const { activate = false, storageOverride = null } = opts;
  const current = loadAiSkills(storageOverride);
  const next = [...current];
  let addedCount = 0;
  let updatedCount = 0;

  for (const rawItem of Array.isArray(incomingSkills) ? incomingSkills : []) {
    const normalized = normalizeAiSkill(rawItem, {
      forceEnabled: activate ? true : false,
      fallbackSource: "imported",
    });
    if (!normalized.instructions) continue;
    normalized.updatedAt = new Date().toISOString();

    const existingIndex = next.findIndex((s) => s.id === normalized.id);
    if (existingIndex >= 0) {
      next[existingIndex] = normalized;
      updatedCount += 1;
    } else {
      next.push(normalized);
      addedCount += 1;
    }
  }

  const saved = saveAiSkills(next, storageOverride);
  return { skills: saved, addedCount, updatedCount };
}

function unquoteYamlValue(val) {
  const trimmed = String(val || "").trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseFrontmatterYaml(yamlBlock) {
  const meta = {};
  const lines = String(yamlBlock || "").replace(/\r\n?/g, "\n").split("\n");
  let activeListKey = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const listMatch = line.match(/^\s*-\s+(.+)$/);
    if (listMatch && activeListKey) {
      if (!Array.isArray(meta[activeListKey])) meta[activeListKey] = [];
      meta[activeListKey].push(unquoteYamlValue(listMatch[1]));
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      activeListKey = null;
      continue;
    }

    const key = kvMatch[1].trim();
    const rawVal = kvMatch[2].trim();

    if (rawVal === "|" || rawVal === ">") {
      activeListKey = null;
      const blockLines = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || !lines[i + 1].trim())) {
        i += 1;
        blockLines.push(lines[i].replace(/^\s{1,4}/, ""));
      }
      meta[key] = blockLines.join(rawVal === ">" ? " " : "\n").trim();
      continue;
    }

    if (!rawVal) {
      meta[key] = [];
      activeListKey = key;
      continue;
    }

    activeListKey = null;
    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      meta[key] = rawVal
        .slice(1, -1)
        .split(",")
        .map((v) => unquoteYamlValue(v))
        .filter(Boolean);
    } else if (/^(true|false)$/i.test(rawVal)) {
      meta[key] = rawVal.toLowerCase() === "true";
    } else {
      meta[key] = unquoteYamlValue(rawVal);
    }
  }

  return meta;
}

/**
 * Parses a Markdown (`SKILL.md` / `.md`) document with optional YAML frontmatter into a normalized skill.
 * @param {string} markdownText
 * @param {{ fallbackName?: string }} [opts={}]
 * @returns {ReturnType<typeof normalizeAiSkill>}
 */
export function parseSkillMarkdown(markdownText, opts = {}) {
  const normalizedText = stripControlChars(markdownText).replace(/\r\n?/g, "\n").trim();
  if (!normalizedText) {
    throw new Error("Markdown skill input is empty.");
  }

  let frontmatter = {};
  let body = normalizedText;
  const fmMatch = normalizedText.match(/^---\n([\s\S]*?)\n---\s*(?:\n([\s\S]*))?$/);
  if (fmMatch) {
    frontmatter = parseFrontmatterYaml(fmMatch[1]);
    body = (fmMatch[2] || "").trim();
  }

  let fallbackTitle = "";
  if (!frontmatter.name && !frontmatter.title) {
    const headingMatch = body.match(/^#\s+([^\n]+)\n+([\s\S]*)$/);
    if (headingMatch) {
      fallbackTitle = headingMatch[1].trim();
      body = headingMatch[2].trim();
    } else if (opts.fallbackName) {
      fallbackTitle = String(opts.fallbackName)
        .replace(/\.(md|markdown|txt)$/i, "")
        .replace(/[-_]+/g, " ")
        .trim();
    }
  }

  const instructions = body || String(frontmatter.instructions || "").trim();
  if (!instructions) {
    throw new Error("Skill Markdown must include instruction text.");
  }

  return normalizeAiSkill(
    {
      id: frontmatter.id,
      name: frontmatter.name || frontmatter.title || fallbackTitle || "Imported Skill",
      description: frontmatter.description || frontmatter.desc || "",
      roles: frontmatter.roles,
      starterPrompt: frontmatter.starterPrompt || frontmatter.starter_prompt || "",
      enabled: Boolean(frontmatter.enabled),
      instructions,
      source: "imported",
    },
    { fallbackSource: "imported" }
  );
}

function escapeYamlScalar(value) {
  const clean = String(value ?? "").replace(/\r\n?/g, " ").replace(/\n/g, " ").trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(clean)) {
    return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return clean;
}

/**
 * Serializes a single skill as a portable `SKILL.md`-compatible Markdown document with YAML frontmatter.
 * @param {Record<string, unknown>} skillInput
 * @returns {string}
 */
export function serializeSkillMarkdown(skillInput) {
  const skill = normalizeAiSkill(skillInput);
  const fmLines = [
    "---",
    `id: ${skill.id}`,
    `name: ${escapeYamlScalar(skill.name)}`,
  ];
  if (skill.description) {
    fmLines.push(`description: ${escapeYamlScalar(skill.description)}`);
  }
  fmLines.push(`roles: [${skill.roles.join(", ")}]`);
  if (skill.starterPrompt) {
    fmLines.push(`starterPrompt: ${escapeYamlScalar(skill.starterPrompt)}`);
  }
  fmLines.push(`enabled: ${skill.enabled ? "true" : "false"}`);
  fmLines.push("---", "");
  return `${fmLines.join("\n")}${skill.instructions}\n`;
}

/**
 * Serializes one or more skills as a versioned JSON export bundle (`woosh-ai-skills-v1`).
 * @param {Array<Record<string, unknown>>} skills
 * @returns {string}
 */
export function serializeSkillsExportJson(skills) {
  const normalized = dedupeSkillList(Array.isArray(skills) ? skills : []);
  return JSON.stringify(
    {
      format: AI_SKILL_EXPORT_FORMAT,
      exportedAt: new Date().toISOString(),
      skills: normalized,
    },
    null,
    2
  );
}

/**
 * Parses either a JSON skill/bundle string or a Markdown `SKILL.md` string into normalized skills.
 * @param {string} rawText
 * @param {{ filename?: string }} [opts={}]
 * @returns {Array<ReturnType<typeof normalizeAiSkill>>}
 */
export function parseSkillsImportPayload(rawText, opts = {}) {
  const text = stripControlChars(rawText).trim();
  if (!text) {
    throw new Error("Import payload is empty.");
  }

  const filename = String(opts.filename || "").trim();
  const looksJson =
    /\.json$/i.test(filename) || text.startsWith("{") || text.startsWith("[");

  if (looksJson) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Invalid JSON skill file: ${err?.message || "parse error"}`);
    }

    const candidates = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.skills)
        ? parsed.skills
        : parsed && typeof parsed === "object"
          ? [parsed]
          : [];

    if (candidates.length === 0) {
      throw new Error("JSON payload contains no skills.");
    }

    const normalized = candidates
      .slice(0, AI_SKILL_MAX_BUNDLE_COUNT)
      .map((item) => normalizeAiSkill(item, { fallbackSource: "imported" }))
      .filter((s) => Boolean(s.instructions));

    if (normalized.length === 0) {
      throw new Error("No valid skills with instructions were found in JSON.");
    }
    return dedupeSkillList(normalized);
  }

  return [parseSkillMarkdown(text, { fallbackName: filename })];
}
