/**
 * @file topPanelDock.test.js
 * @description Unit tests for `topPanelDock.js` and transient top-dock/CMS artifact stripping.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  TOP_PANEL_CHANGE_EVENT,
  getTopPanelDock,
  mountInTopDock,
  requestTopPanelOpen,
  closeTopPanel,
  isTopPanelOpen,
  getActiveTopPanelId,
  resetTopPanelDockState,
} from "./topPanelDock.js";
import { stripTransientCmsMarkersFromHtml } from "./sourceStudioCore.js";
import { cleanCmsArtifacts } from "./serializer.js";

function createFakeEnvironment({ initialScrollY = 0, hasSkipLink = false, dockHeight = 320, reducedMotion = false } = {}) {
  const scrollCalls = [];
  const dispatchedEvents = [];

  function makeNode(tagName, { attrs = {}, classes = [] } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const classSet = new Set(classes);
    const children = [];
    const node = {
      tagName: String(tagName).toUpperCase(),
      parentNode: null,
      children,
      isConnected: true,
      innerHTML: "",
      classList: {
        add(...cs) {
          cs.forEach((c) => classSet.add(c));
        },
        remove(...cs) {
          cs.forEach((c) => classSet.delete(c));
        },
        contains(c) {
          return classSet.has(c);
        },
        get length() {
          return classSet.size;
        },
        [Symbol.iterator]() {
          return classSet.values();
        },
      },
      get firstChild() {
        return children[0] || null;
      },
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.children.indexOf(this);
        return idx >= 0 ? this.parentNode.children[idx + 1] || null : null;
      },
      getAttribute(k) {
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      setAttribute(k, v) {
        attrMap.set(k, String(v));
      },
      hasAttribute(k) {
        return attrMap.has(k);
      },
      removeAttribute(k) {
        attrMap.delete(k);
      },
      appendChild(child) {
        if (child.parentNode) {
          const prevIdx = child.parentNode.children.indexOf(child);
          if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
        }
        child.parentNode = this;
        children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        if (newNode.parentNode) {
          const prevIdx = newNode.parentNode.children.indexOf(newNode);
          if (prevIdx >= 0) newNode.parentNode.children.splice(prevIdx, 1);
        }
        newNode.parentNode = this;
        if (!refNode) {
          children.push(newNode);
          return newNode;
        }
        const idx = children.indexOf(refNode);
        if (idx === -1) children.push(newNode);
        else children.splice(idx, 0, newNode);
        return newNode;
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
      },
      querySelectorAll(selector) {
        const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
        const matchesPart = (el, part, isDirectChild) => {
          if (part.startsWith(":scope > ")) {
            if (!isDirectChild) return false;
            part = part.slice(":scope > ".length).trim();
          }
          if (part === ".skip-link") return el.classList.contains("skip-link");
          if (part === "[data-woosh-artifact]") return el.hasAttribute("data-woosh-artifact");
          if (part === "[data-woosh-theme]") return el.hasAttribute("data-woosh-theme");
          if (part === "[data-woosh-form-target]") return el.hasAttribute("data-woosh-form-target");
          if (part.startsWith("#")) return el.getAttribute("id") === part.slice(1);
          if (/^[a-z0-9-]+$/i.test(part)) return el.tagName.toLowerCase() === part.toLowerCase();
          return false;
        };

        const out = [];
        const walk = (parent, depth) => {
          for (const ch of parent.children) {
            if (parts.some((p) => matchesPart(ch, p, depth === 0))) {
              out.push(ch);
            }
            walk(ch, depth + 1);
          }
        };
        walk(this, 0);
        return out;
      },
    };
    return node;
  }

  const body = makeNode("body");
  if (hasSkipLink) {
    body.appendChild(makeNode("a", { classes: ["skip-link"] }));
  }
  const mainContent = makeNode("main");
  body.appendChild(mainContent);

  const root = makeNode("html");
  root.appendChild(body);

  let currentScrollY = initialScrollY;

  const win = {
    get scrollY() {
      return currentScrollY;
    },
    set scrollY(v) {
      currentScrollY = v;
    },
    scrollTo(arg1, arg2) {
      const top = typeof arg1 === "object" && arg1 !== null ? arg1.top : arg2;
      const behavior = typeof arg1 === "object" && arg1 !== null ? arg1.behavior : "auto";
      currentScrollY = top;
      scrollCalls.push({ top, behavior });
    },
    matchMedia(query) {
      if (query.includes("prefers-reduced-motion")) {
        return { matches: reducedMotion, addEventListener() {}, removeEventListener() {} };
      }
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const doc = {
    documentElement: root,
    body,
    createElement(tag) {
      const el = makeNode(tag);
      if (tag.toLowerCase() === "woosh-top-dock") {
        el._open = false;
        el.setOpen = (v) => {
          el._open = Boolean(v);
          el.setAttribute("data-open", el._open ? "true" : "false");
        };
        el.getMeasuredHeight = () => (el._open ? dockHeight : 0);
      }
      return el;
    },
    querySelector(sel) {
      return root.querySelector(sel);
    },
    querySelectorAll(sel) {
      return root.querySelectorAll(sel);
    },
    dispatchEvent(evt) {
      dispatchedEvents.push(evt);
      return true;
    },
  };

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
      this.bubbles = Boolean(init.bubbles);
      this.composed = Boolean(init.composed);
    }
  }

  return {
    win,
    doc,
    body,
    root,
    mainContent,
    makeNode,
    scrollCalls,
    dispatchedEvents,
    FakeCustomEvent,
  };
}

async function withFakeDom(env, fn) {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.CustomEvent;
  globalThis.window = env.win;
  globalThis.document = env.doc;
  globalThis.CustomEvent = env.FakeCustomEvent;
  try {
    return await fn();
  } finally {
    resetTopPanelDockState();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.CustomEvent = prevEvent;
  }
}

test("getTopPanelDock places <woosh-top-dock> first in body or right after .skip-link, and mountInTopDock is idempotent", async () => {
  const envNoSkip = createFakeEnvironment({ hasSkipLink: false });
  await withFakeDom(envNoSkip, () => {
    const dock1 = getTopPanelDock();
    const dock2 = getTopPanelDock();
    assert.equal(dock1, dock2);
    assert.equal(envNoSkip.body.children[0], dock1);
    assert.equal(dock1.getAttribute("data-woosh-artifact"), "true");

    const panel = envNoSkip.makeNode("woosh-meta-plugin");
    mountInTopDock(panel);
    mountInTopDock(panel);
    assert.equal(panel.parentNode, dock1);
    assert.equal(dock1.children.length, 1);
  });

  const envSkip = createFakeEnvironment({ hasSkipLink: true });
  await withFakeDom(envSkip, () => {
    const dock = getTopPanelDock();
    assert.ok(envSkip.body.children[0].classList.contains("skip-link"));
    assert.equal(envSkip.body.children[1], dock);
    assert.equal(envSkip.body.children[2], envSkip.mainContent);
  });
});

test("requestTopPanelOpen enforces single active panel and closes previous panel synchronously", async () => {
  const env = createFakeEnvironment({ initialScrollY: 480, reducedMotion: true });
  await withFakeDom(env, () => {
    const lifecycle = [];
    const first = requestTopPanelOpen({
      id: "panel-a",
      onClose: (opts) => lifecycle.push(["close-a", opts]),
      onFinalizeHide: () => lifecycle.push(["finalize-a"]),
      scrollToTop: true,
    });
    assert.equal(first.prevId, null);
    assert.equal(isTopPanelOpen("panel-a"), true);
    assert.equal(getActiveTopPanelId(), "panel-a");
    assert.equal(env.win.scrollY, 0);

    const second = requestTopPanelOpen({
      id: "panel-b",
      onClose: (opts) => lifecycle.push(["close-b", opts]),
      onFinalizeHide: () => lifecycle.push(["finalize-b"]),
      scrollToTop: true,
    });
    assert.equal(second.prevId, "panel-a");
    assert.equal(isTopPanelOpen("panel-a"), false);
    assert.equal(isTopPanelOpen("panel-b"), true);
    assert.equal(getActiveTopPanelId(), "panel-b");

    assert.deepEqual(lifecycle, [
      ["close-a", { immediate: true, skipScrollRestore: true }],
      ["finalize-a"],
    ]);

    const events = env.dispatchedEvents.filter((e) => e.type === TOP_PANEL_CHANGE_EVENT);
    assert.equal(events.length, 2);
    assert.deepEqual(events[1].detail, { isOpen: true, id: "panel-b", prevId: "panel-a" });
  });
});

test("closeTopPanel restores saved scrollY only when user stayed near the top", async () => {
  const envNearTop = createFakeEnvironment({ initialScrollY: 640, dockHeight: 300, reducedMotion: true });
  await withFakeDom(envNearTop, () => {
    let finalized = false;
    requestTopPanelOpen({
      id: "meta",
      onFinalizeHide: () => {
        finalized = true;
      },
    });
    assert.equal(envNearTop.win.scrollY, 0);
    // Simulate minor reading inside dock (<= 300 + 140)
    envNearTop.win.scrollY = 200;

    const res = closeTopPanel("meta");
    assert.deepEqual(res, { closed: true });
    assert.equal(finalized, true);
    assert.equal(envNearTop.win.scrollY, 640);
    assert.equal(isTopPanelOpen(), false);
    const lastEvt = envNearTop.dispatchedEvents.at(-1);
    assert.deepEqual(lastEvt.detail, { isOpen: false, id: null, closedId: "meta" });
  });

  const envScrolledFar = createFakeEnvironment({ initialScrollY: 640, dockHeight: 300, reducedMotion: true });
  await withFakeDom(envScrolledFar, () => {
    requestTopPanelOpen({ id: "meta" });
    // User scrolled well past dock + 140px tolerance
    envScrolledFar.win.scrollY = 950;

    closeTopPanel("meta");
    assert.equal(envScrolledFar.win.scrollY, 950);
  });
});

test("rapid close then reopen cancels pending finalize on same panel and flushes other panels", async () => {
  const env = createFakeEnvironment({ initialScrollY: 0, reducedMotion: false });
  await withFakeDom(env, async () => {
    let aFinalized = 0;
    let bFinalized = 0;

    requestTopPanelOpen({
      id: "panel-a",
      onFinalizeHide: () => {
        aFinalized += 1;
      },
    });
    closeTopPanel("panel-a");
    assert.equal(aFinalized, 0);

    // Reopen panel-a before 230ms fallback completes: pending hide must be canceled.
    requestTopPanelOpen({
      id: "panel-a",
      onFinalizeHide: () => {
        aFinalized += 1;
      },
    });
    await new Promise((r) => setTimeout(r, 270));
    assert.equal(aFinalized, 0);

    // Close panel-a, then immediately open panel-b: panel-a's pending hide must flush synchronously.
    closeTopPanel("panel-a");
    assert.equal(aFinalized, 0);
    requestTopPanelOpen({
      id: "panel-b",
      onFinalizeHide: () => {
        bFinalized += 1;
      },
    });
    assert.equal(aFinalized, 1);
    assert.equal(bFinalized, 0);
  });
});

test("stripTransientCmsMarkersFromHtml strips top dock and transient CMS tags while preserving authored form-editor", () => {
  const input = [
    '<woosh-top-dock data-woosh-artifact="true"><woosh-meta-plugin></woosh-meta-plugin><form-editor data-woosh-artifact="true"></form-editor></woosh-top-dock>',
    '<main><form-editor target="#contact"></form-editor></main>',
    '<woosh-ui></woosh-ui>',
    '<sitemap-editor data-woosh-artifact="true"></sitemap-editor>',
  ].join("\n");

  const cleaned = stripTransientCmsMarkersFromHtml(input);
  assert.equal(cleaned.includes("woosh-top-dock"), false);
  assert.equal(cleaned.includes("woosh-meta-plugin"), false);
  assert.equal(cleaned.includes("woosh-ui"), false);
  assert.equal(cleaned.includes("sitemap-editor"), false);
  assert.equal(cleaned.includes('data-woosh-artifact="true"'), false);
  assert.ok(cleaned.includes('<form-editor target="#contact"></form-editor>'));
});

test("cleanCmsArtifacts removes woosh-top-dock and data-woosh-artifact anchors while preserving authored form-editor", () => {
  const env = createFakeEnvironment();
  const dock = env.makeNode("woosh-top-dock", { attrs: { "data-woosh-artifact": "true" } });
  const transientFormEditor = env.makeNode("form-editor", { attrs: { "data-woosh-artifact": "true" } });
  dock.appendChild(transientFormEditor);
  env.body.insertBefore(dock, env.body.firstChild);

  const wooshUi = env.makeNode("woosh-ui");
  env.body.appendChild(wooshUi);

  const authoredFormEditor = env.makeNode("form-editor", {
    attrs: { target: "#lead-form", open: "", editable: "", "data-woosh-theme": "dark" },
  });
  env.mainContent.appendChild(authoredFormEditor);

  cleanCmsArtifacts(env.root);

  assert.equal(env.root.querySelectorAll("woosh-top-dock").length, 0);
  assert.equal(env.root.querySelectorAll("woosh-ui").length, 0);
  const remainingFormEditors = env.root.querySelectorAll("form-editor");
  assert.equal(remainingFormEditors.length, 1);
  assert.equal(remainingFormEditors[0], authoredFormEditor);
  assert.equal(authoredFormEditor.hasAttribute("open"), false);
  assert.equal(authoredFormEditor.hasAttribute("editable"), false);
  assert.equal(authoredFormEditor.hasAttribute("data-woosh-theme"), false);
});
