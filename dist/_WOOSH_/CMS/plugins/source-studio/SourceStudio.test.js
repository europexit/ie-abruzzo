import test from "node:test";
import assert from "node:assert/strict";
import { SourceStudio } from "./SourceStudio.js";
import { sanitizeSitePath, isTextEditablePath } from "../../lib/sourceStudioCore.js";

test("SourceStudio imports cleanly in Node and exposes pure source helpers", () => {
  assert.equal(typeof SourceStudio, "function");
  const sanitized = sanitizeSitePath("/docs//guide.html");
  assert.equal(sanitized.ok, true);
  assert.equal(sanitized.siteRelPath, "docs/guide.html");
  assert.equal(isTextEditablePath("/css/style.css"), true);
  assert.equal(isTextEditablePath("/img/logo.png"), false);
});
