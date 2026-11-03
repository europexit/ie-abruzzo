/**
 * @file woosh.js
 * @description Unified loader script for Woosh SmartPage.
 * Loads self-registering components and initializes CMS toolbar in edit mode.
 *
 * @license AGPL-3.0-only
 */

import "./components/register.js";

async function initWoosh() {
  const isEditMode = (localStorage.getItem("WooshEditMode") || "").toLowerCase() === "true";

  // Check if page was opened to test a separate base URL (?woosh_base_test=...)
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const testBase = urlParams.get("woosh_base_test");
    if (testBase && document.head) {
      let baseEl = document.head.querySelector("base");
      if (!baseEl) {
        baseEl = document.createElement("base");
        document.head.insertBefore(baseEl, document.head.firstChild);
      }
      baseEl.setAttribute("href", testBase);
    }
  } catch (e) {}

  // Lazily load CMS engine only when edit mode is active
  if (isEditMode) {
    await import("./components/SmartPageComponent.js");
    if (!document.querySelector("smart-page-ui")) {
      document.body.appendChild(document.createElement("smart-page-ui"));
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initWoosh, { once: true });
} else {
  initWoosh();
}
