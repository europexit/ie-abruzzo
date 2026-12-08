/**
 * @file net.js
 * @module woosh/lib/net
 * @description Zero-dependency network transport utilities with AbortController timeouts,
 * caller signal linking, safe exponential backoff retries for idempotent operations,
 * bounded concurrency pools, and structured JSON/HTTP error normalization.
 * @license AGPL-3.0-only
 */

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Returns true when an HTTP status code represents a transient/retryable error.
 * @param {number} status
 * @returns {boolean}
 */
export function isRetryableHttpStatus(status) {
  return RETRYABLE_STATUSES.has(Number(status));
}

/**
 * Normalizes a caught fetch/HTTP failure into an Error with consistent metadata.
 * @param {unknown} err
 * @param {Object} [extra={}]
 * @returns {Error}
 */
export function normalizeNetworkError(err, extra = {}) {
  if (err instanceof Error) {
    if (extra.status !== undefined && err.status === undefined) err.status = extra.status;
    if (extra.code !== undefined && err.code === undefined) err.code = extra.code;
    if (extra.isTimeout !== undefined && err.isTimeout === undefined) err.isTimeout = extra.isTimeout;
    if (extra.isOffline !== undefined && err.isOffline === undefined) err.isOffline = extra.isOffline;
    if (extra.retryable !== undefined && err.retryable === undefined) err.retryable = extra.retryable;
    if (extra.data !== undefined && err.data === undefined) err.data = extra.data;
    return err;
  }
  const wrapped = new Error(String(err || "Network request failed"));
  Object.assign(wrapped, extra);
  return wrapped;
}

/**
 * Sleeps for `ms` milliseconds, rejecting early with an AbortError if `signal` aborts.
 * @param {number} ms
 * @param {AbortSignal|null} [signal=null]
 * @returns {Promise<void>}
 */
export function sleepWithAbort(ms, signal = null) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    const err = new Error("Aborted");
    err.name = "AbortError";
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error("Aborted");
      err.name = "AbortError";
      reject(err);
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const trimmed = String(headerVal).trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 30000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 30000);
  }
  return 0;
}

function isBrowserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * Performs `fetch` with a bounded timeout and optional parent AbortSignal linking.
 *
 * @param {RequestInfo|URL} input
 * @param {RequestInit & { timeoutMs?: number, fetchImpl?: typeof fetch }} [options={}]
 * @returns {Promise<Response>}
 */
export async function fetchWithTimeout(input, options = {}) {
  const {
    timeoutMs = 10000,
    signal: callerSignal = null,
    fetchImpl = null,
    ...fetchInit
  } = options;

  const doFetch = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!doFetch) {
    const err = new Error("Fetch API is unavailable in this environment.");
    err.code = "FETCH_UNAVAILABLE";
    err.retryable = false;
    throw err;
  }

  if (callerSignal?.aborted) {
    const err = new Error("Request aborted by caller.");
    err.name = "AbortError";
    err.retryable = false;
    throw err;
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const onCallerAbort = () => {
    controller.abort(callerSignal.reason);
  };

  if (callerSignal) {
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error(`Request timed out after ${timeoutMs}ms`);
      err.name = "TimeoutError";
      err.isTimeout = true;
      controller.abort(err);
    }, timeoutMs);
  }

  try {
    return await doFetch(input, {
      ...fetchInit,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
      timeoutErr.name = "TimeoutError";
      timeoutErr.code = "ETIMEDOUT";
      timeoutErr.isTimeout = true;
      timeoutErr.retryable = true;
      timeoutErr.cause = err;
      throw timeoutErr;
    }
    if (callerSignal?.aborted || err?.name === "AbortError") {
      const abortErr = normalizeNetworkError(err, { code: "ABORT_ERR", retryable: false });
      abortErr.name = "AbortError";
      abortErr.retryable = false;
      throw abortErr;
    }
    const offline = isBrowserOffline();
    throw normalizeNetworkError(err, {
      code: offline ? "OFFLINE" : "NETWORK_ERROR",
      isOffline: offline,
      retryable: true,
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * Performs `fetchWithTimeout` with bounded exponential backoff retries.
 * By default, ONLY retries idempotent HTTP methods (GET, HEAD, OPTIONS) unless
 * `retryUnsafe: true` is explicitly passed for compare-and-swap / idempotent writes.
 *
 * @param {RequestInfo|URL} input
 * @param {RequestInit & {
 *   timeoutMs?: number,
 *   retries?: number,
 *   baseDelayMs?: number,
 *   maxDelayMs?: number,
 *   retryUnsafe?: boolean,
 *   fetchImpl?: typeof fetch,
 *   onRetry?: (info: { attempt: number, maxRetries: number, delayMs: number, error?: Error, status?: number }) => void
 * }} [options={}]
 * @returns {Promise<Response>}
 */
export async function fetchWithRetry(input, options = {}) {
  const {
    timeoutMs = 10000,
    retries = 2,
    baseDelayMs = 300,
    maxDelayMs = 5000,
    retryUnsafe = false,
    onRetry = null,
    ...rest
  } = options;

  const method = String(rest.method || "GET").toUpperCase();
  const canRetryMethod = retryUnsafe || IDEMPOTENT_METHODS.has(method);
  const maxRetries = canRetryMethod ? Math.max(0, Number(retries) || 0) : 0;

  let attempt = 0;
  while (true) {
    try {
      const res = await fetchWithTimeout(input, { ...rest, timeoutMs });
      if (res && !res.ok && isRetryableHttpStatus(res.status) && attempt < maxRetries) {
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.("Retry-After"));
        const expMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120));
        const delayMs = retryAfterMs > 0 ? retryAfterMs : expMs;
        attempt += 1;
        // Drain body so underlying socket/stream can be recycled
        try {
          await res.body?.cancel?.();
        } catch {}
        if (typeof onRetry === "function") {
          onRetry({ attempt, maxRetries, delayMs, status: res.status });
        }
        await sleepWithAbort(delayMs, rest.signal || null);
        continue;
      }
      return res;
    } catch (err) {
      if (err?.name === "AbortError" && !err?.isTimeout) {
        throw err;
      }
      if (!err?.retryable || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = Math.min(
        maxDelayMs,
        baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120)
      );
      attempt += 1;
      if (typeof onRetry === "function") {
        onRetry({ attempt, maxRetries, delayMs, error: err });
      }
      await sleepWithAbort(delayMs, rest.signal || null);
    }
  }
}

/**
 * Parses a JSON (or fallback text) response, throwing a structured Error on `!res.ok`.
 * @param {Response} res
 * @param {string} [fallbackPrefix=""]
 * @returns {Promise<any>}
 */
export async function parseJsonOrThrow(res, fallbackPrefix = "") {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    const baseMsg = data?.error || data?.message || `HTTP ${res.status}: ${text || res.statusText}`;
    const err = new Error(fallbackPrefix ? `${fallbackPrefix}: ${baseMsg}` : baseMsg);
    err.status = res.status;
    err.retryable = isRetryableHttpStatus(res.status);
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Maps over `items` with bounded concurrency, preserving order and returning settled-style or raw results.
 * @template T, R
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<R>} workerFn
 * @param {number} [concurrency=4]
 * @returns {Promise<R[]>}
 */
export async function runWithConcurrency(items, workerFn, concurrency = 4) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, list.length));
  const results = new Array(list.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < list.length) {
      const idx = nextIdx++;
      results[idx] = await workerFn(list[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}
