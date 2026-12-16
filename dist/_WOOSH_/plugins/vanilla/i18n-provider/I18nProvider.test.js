import test from "node:test";
import assert from "node:assert/strict";
import { I18nEngine, I18nProvider, isRtlLocale } from "./I18nProvider.js";

test("I18nEngine translates keys, plurals, and RTL locales cleanly in Node", () => {
  assert.equal(typeof I18nProvider, "function");
  assert.equal(isRtlLocale("ar"), true);
  assert.equal(isRtlLocale("en"), false);

  const engine = new I18nEngine("en", "en");
  engine.addTranslations("en", { hello: "Hello {name}", item_one: "1 item", item_other: "{count} items" });
  engine.addTranslations("it", { hello: "Ciao {name}" });

  assert.equal(engine.t("hello", { name: "Ada" }), "Hello Ada");
  assert.equal(engine.t("item", { count: 3 }), "3 items");
  engine.setLocale("it");
  assert.equal(engine.t("hello", { name: "Ada" }), "Ciao Ada");
});
