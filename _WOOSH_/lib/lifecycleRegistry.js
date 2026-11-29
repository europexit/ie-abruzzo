/**
 * @file lifecycleRegistry.js
 * @description Shared lifecycle hook & completion-event barrier registry for
 * Woosh SmartPage CMS. Prevents race conditions when external or asynchronous
 * components are triggered during Save, Publish, Download, Create Page, Import,
 * or Delete workflows by arming completion-event listeners before lifecycle
 * events dispatch and awaiting registered tasks with non-blocking timeout guards.
 *
 * @license AGPL-3.0-only
 */

export const DEFAULT_LIFECYCLE_TIMEOUT_MS = 5000;

const REGISTRY_KEY = "__wooshLifecycleRegistry";

function getRegistryStore() {
  const root = typeof globalThis !== "undefined" ? globalThis : window;
  if (!root[REGISTRY_KEY]) {
    root[REGISTRY_KEY] = {
      hooks: [],
      nextAutoId: 1,
    };
  }
  return root[REGISTRY_KEY];
}

function normalizePhases(phase) {
  if (!phase) return [];
  const arr = Array.isArray(phase) ? phase : [phase];
  return arr.map((p) => String(p).trim()).filter(Boolean);
}

function normalizeEventList(waitForEvent, waitForEvents) {
  const list = [];
  if (waitForEvent) {
    if (Array.isArray(waitForEvent)) list.push(...waitForEvent);
    else list.push(waitForEvent);
  }
  if (waitForEvents) {
    if (Array.isArray(waitForEvents)) list.push(...waitForEvents);
    else list.push(waitForEvents);
  }
  return list.map((name) => String(name).trim()).filter(Boolean);
}

/**
 * Registers a component lifecycle hook or completion-event barrier that Woosh
 * awaits during matching CMS lifecycle phases.
 *
 * @param {Object} entry
 * @param {string} [entry.id] - Unique hook ID (re-registering replaces same ID).
 * @param {string|string[]} entry.phase - Lifecycle event name(s), e.g. "woosh:before-save".
 * @param {string} [entry.selector] - CSS selector scoped to active page elements.
 * @param {boolean} [entry.always=false] - Run even if selector matches 0 elements.
 * @param {string|string[]} [entry.waitForEvent] - Completion event name(s) to await.
 * @param {string[]} [entry.waitForEvents] - Alias list of completion event names.
 * @param {"element"|"document"|"window"} [entry.eventTarget] - Target emitting completion event.
 * @param {string} [entry.triggerEvent] - Optional event dispatched once barrier is armed.
 * @param {Function} [entry.handler] - Optional sync/async function `(ctx) => Promise|void`.
 * @param {Function} [entry.when] - Optional predicate `(ctx) => boolean`.
 * @param {Function} [entry.isPending] - Optional predicate `(targetOrNull, ctx) => boolean`.
 * @param {number} [entry.timeoutMs=5000] - Max wait per barrier/handler before warning & continuing.
 * @returns {Function} Unregister callback.
 */
export function registerLifecycleHook(entry = {}) {
  const store = getRegistryStore();
  const phases = normalizePhases(entry.phase);
  if (phases.length === 0) {
    throw new Error("registerLifecycleHook requires a non-empty `phase` string or array.");
  }

  const id = String(entry.id || `woosh-hook-${store.nextAutoId++}`);
  const timeoutMs =
    typeof entry.timeoutMs === "number" && entry.timeoutMs > 0
      ? entry.timeoutMs
      : DEFAULT_LIFECYCLE_TIMEOUT_MS;

  const normalized = {
    id,
    phases,
    selector: entry.selector ? String(entry.selector).trim() : "",
    always: Boolean(entry.always),
    waitForEvents: normalizeEventList(entry.waitForEvent, entry.waitForEvents),
    eventTarget:
      entry.eventTarget || (entry.selector ? "element" : "document"),
    triggerEvent: entry.triggerEvent ? String(entry.triggerEvent).trim() : "",
    handler: typeof entry.handler === "function" ? entry.handler : null,
    when: typeof entry.when === "function" ? entry.when : null,
    isPending: typeof entry.isPending === "function" ? entry.isPending : null,
    timeoutMs,
  };

  const existingIdx = store.hooks.findIndex((h) => h.id === id);
  if (existingIdx >= 0) {
    store.hooks[existingIdx] = normalized;
  } else {
    store.hooks.push(normalized);
  }

  return () => unregisterLifecycleHook(id);
}

/**
 * Removes a registered hook by ID.
 * @param {string} id
 */
export function unregisterLifecycleHook(id) {
  const store = getRegistryStore();
  store.hooks = store.hooks.filter((h) => h.id !== id);
}

/**
 * Lists registered hooks, optionally filtered by lifecycle phase.
 * @param {string} [phase]
 * @returns {Array<Object>}
 */
export function getLifecycleHooks(phase) {
  const store = getRegistryStore();
  if (!phase) return [...store.hooks];
  return store.hooks.filter((h) => h.phases.includes(phase));
}

function withTimeout(promise, ms, timeoutMessage, abortController) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        abortController?.abort();
      } catch {}
      reject(new Error(timeoutMessage));
    }, ms);
  });

  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timer !== null) clearTimeout(timer);
    }),
    timeoutPromise,
  ]);
}

function waitForAnyEventOnce(target, eventNames, abortController) {
  return new Promise((resolve) => {
    if (!target || typeof target.addEventListener !== "function" || eventNames.length === 0) {
      resolve(null);
      return;
    }

    let settled = false;
    const listeners = [];

    const cleanup = () => {
      listeners.forEach(([name, fn]) => {
        try {
          target.removeEventListener(name, fn);
        } catch {}
      });
    };

    if (abortController?.signal) {
      abortController.signal.addEventListener("abort", cleanup, { once: true });
    }

    for (const evName of eventNames) {
      const handler = (ev) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ev);
      };
      listeners.push([evName, handler]);
      target.addEventListener(evName, handler, { once: true });
    }
  });
}

function getRootOrigFlag() {
  if (typeof document === "undefined") return true;
  const attr = document.documentElement?.getAttribute("data-woosh-orig");
  if (attr === "false") return false;
  if (attr === "true") return true;
  return true;
}

/**
 * Prepares hooks and arms completion-event barriers for a lifecycle phase
 * BEFORE the CustomEvent is dispatched on `document`, eliminating races.
 *
 * @param {string} phase
 * @param {Object} detail
 * @returns {{ flush: () => Promise<{ warnings: Array<Object> }>, abort: () => void }}
 */
export function prepareLifecycleHooks(phase, detail = {}) {
  const hooks = getLifecycleHooks(phase);
  const warnings = [];
  const abortControllers = [];
  const armed = [];

  const baseOrig =
    typeof detail.renderOriginal === "boolean"
      ? detail.renderOriginal
      : getRootOrigFlag();

  for (const hook of hooks) {
    let elements = [];
    if (hook.selector && typeof document !== "undefined") {
      try {
        elements = Array.from(document.querySelectorAll(hook.selector));
      } catch (err) {
        const msg = `[Woosh Lifecycle] Invalid selector "${hook.selector}" for hook "${hook.id}": ${err.message}`;
        console.warn(msg, err);
        warnings.push({ hookId: hook.id, phase, type: "selector-error", message: msg, error: err });
        continue;
      }
      if (elements.length === 0 && !hook.always) {
        continue;
      }
    }

    const baseCtx = {
      phase,
      detail,
      elements,
      renderOriginal: baseOrig,
      orig: baseOrig,
    };

    if (hook.when) {
      let shouldRun = false;
      try {
        shouldRun = Boolean(hook.when(baseCtx));
      } catch (err) {
        const msg = `[Woosh Lifecycle] Predicate error in "${hook.id}" during ${phase}: ${err.message}`;
        console.warn(msg, err);
        warnings.push({ hookId: hook.id, phase, type: "predicate-error", message: msg, error: err });
        continue;
      }
      if (!shouldRun) continue;
    }

    const barrierTargets = [];
    if (hook.waitForEvents.length > 0) {
      let targets = [];
      if (hook.eventTarget === "window" && typeof window !== "undefined") {
        targets = [window];
      } else if (hook.eventTarget === "document" || elements.length === 0) {
        if (typeof document !== "undefined") targets = [document];
      } else {
        targets = elements;
      }

      for (const target of targets) {
        if (hook.isPending) {
          try {
            if (!hook.isPending(target === document || target === window ? null : target, baseCtx)) {
              continue;
            }
          } catch (err) {
            const msg = `[Woosh Lifecycle] isPending check failed in "${hook.id}": ${err.message}`;
            console.warn(msg, err);
            warnings.push({ hookId: hook.id, phase, type: "pending-error", message: msg, error: err });
            continue;
          }
        }

        const ac = new AbortController();
        abortControllers.push(ac);
        barrierTargets.push({
          eventLabel: hook.waitForEvents.join(" | "),
          promise: waitForAnyEventOnce(target, hook.waitForEvents, ac),
          abortController: ac,
        });
      }
    }

    armed.push({ hook, elements, baseCtx, barrierTargets });
  }

  const abort = () => {
    abortControllers.forEach((ac) => {
      try {
        ac.abort();
      } catch {}
    });
  };

  const flush = async () => {
    if (armed.length === 0) {
      return { warnings };
    }

    const tasks = armed.map(async ({ hook, elements, baseCtx, barrierTargets }) => {
      // 1. Trigger any explicit component trigger event now that listeners are armed
      if (hook.triggerEvent) {
        const dispatchTargets =
          elements.length > 0 && hook.eventTarget === "element"
            ? elements
            : typeof document !== "undefined"
              ? [document]
              : [];

        for (const t of dispatchTargets) {
          try {
            t.dispatchEvent(
              new CustomEvent(hook.triggerEvent, {
                bubbles: true,
                composed: true,
                detail: {
                  ...baseCtx,
                  element: t === document ? null : t,
                },
              })
            );
          } catch (err) {
            const msg = `[Woosh Lifecycle] Failed dispatching triggerEvent "${hook.triggerEvent}" for "${hook.id}": ${err.message}`;
            console.warn(msg, err);
            warnings.push({ hookId: hook.id, phase, type: "trigger-error", message: msg, error: err });
          }
        }
      }

      // 2. Run handler if provided, guarded by timeout
      if (hook.handler) {
        const handlerAc = new AbortController();
        abortControllers.push(handlerAc);
        try {
          await withTimeout(
            hook.handler({
              ...baseCtx,
              element: elements[0] || null,
              signal: handlerAc.signal,
            }),
            hook.timeoutMs,
            `Component "${hook.id}" handler timed out after ${hook.timeoutMs}ms during ${phase}`,
            handlerAc
          );
        } catch (err) {
          const msg = `[Woosh Lifecycle] "${hook.id}" warning during ${phase}: ${err?.message || err}`;
          console.warn(msg, err);
          warnings.push({ hookId: hook.id, phase, type: "handler-warning", message: msg, error: err });
        }
      }

      // 3. Await any armed completion-event barriers, guarded by timeout
      if (barrierTargets.length > 0) {
        await Promise.all(
          barrierTargets.map(async ({ eventLabel, promise, abortController }) => {
            try {
              await withTimeout(
                promise,
                hook.timeoutMs,
                `Timed out waiting ${hook.timeoutMs}ms for "${eventLabel}" from "${hook.id}" during ${phase}`,
                abortController
              );
            } catch (err) {
              const msg = `[Woosh Lifecycle] ${err?.message || err}`;
              console.warn(msg, err);
              warnings.push({ hookId: hook.id, phase, type: "barrier-timeout", message: msg, error: err });
            }
          })
        );
      }
    });

    await Promise.all(tasks);
    return { warnings };
  };

  return { flush, abort };
}
