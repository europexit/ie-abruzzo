import test from "node:test";
import assert from "node:assert/strict";
import { ThemeSwitcher, readStoredTheme, writeStoredTheme } from "./ThemeSwitcher.js";

test("ThemeSwitcher persists light/dark theme safely in Node", () => {
  assert.equal(typeof ThemeSwitcher, "function");
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };

  assert.equal(readStoredTheme(storage), null);
  writeStoredTheme("light", storage);
  assert.equal(readStoredTheme(storage), "light");
  writeStoredTheme("dark", storage);
  assert.equal(readStoredTheme(storage), "dark");
});
