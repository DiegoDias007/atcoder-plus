import { cleanupLegacyLocalStorage, createKvStore } from "../storage/kv-store.js";

const API_BASE = "https://kenkoooo.com/atcoder/atcoder-api/v3";
const PROBLEM_MODELS_URL = "https://kenkoooo.com/atcoder/resources/problem-models.json";
const PROBLEMS_LIST_URL = "https://kenkoooo.com/atcoder/resources/problems.json";

const USER_STORE_PREFIX = "au_user_store_v2_";
const USER_STORE_INDEX_KEY = "au_user_store_index_v2";
const PROBLEM_MODELS_CACHE_KEY = "au_problem_models_v2";
const PROBLEMS_LIST_CACHE_KEY = "au_problems_list_v2";
const LEGACY_MIGRATED_KEY = "au_storage_migrated_v2";

const LEGACY_LOCALSTORAGE_PREFIXES = [
  "au_activity_v1_",
  "au_solved_problems_v1_",
  "au_user_submissions_v1_",
];
const LEGACY_LOCALSTORAGE_KEYS = [
  "au_activity_index_v1",
  "au_solved_problems_index_v1",
  "au_user_submissions_index_v1",
  "au_problem_models_v1",
  "au_problems_list_v1",
];

export const DEFAULT_ACTIVITY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SUBMISSIONS_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_CACHED_USERS = 20;
// Kenkoooo's API docs ask clients to sleep > 1s between API v3 accesses.
const DEFAULT_PAGE_DELAY_MS = 1050;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_BACKOFF_MS = 1000;
const MAX_RETRY_AFTER_MS = 10_000;
const MAX_PAGES_PER_GAP = 30;
const MAX_ALL_TIME_PAGES = 200;
const SUBMISSIONS_PAGE_SIZE = 500;
const CRAWL_LAG_BUFFER_SEC = 10 * 60;
const DAY_SEC = 24 * 60 * 60;
// AtCoder launched in 2012; stepping further back than this jumps directly to 0.
const ATCODER_LAUNCH_EPOCH_SEC = 1_325_376_000; // 2012-01-01T00:00:00Z
const LOOKBACK_STEPS_SEC = [
  30 * DAY_SEC,
  180 * DAY_SEC,
  365 * DAY_SEC,
  730 * DAY_SEC,
  1460 * DAY_SEC,
];
const PENDING_VERDICTS = new Set(["WJ", "WR", ""]);
const JUDGING_PROGRESS_RE = /^\d+\/\d+$/;

let nextBridgeRequestSeq = 1;

function pad2(n) {
  return String(n).padStart(2, "0");
}

function createAbortError() {
  return new DOMException("Aborted", "AbortError");
}

function isPendingResult(result) {
  const text = typeof result === "string" ? result.trim() : "";
  return PENDING_VERDICTS.has(text) || JUDGING_PROGRESS_RE.test(text);
}

/**
 * Format a Date instance into a local YYYY-MM-DD calendar key.
 */
export function formatLocalDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Convert a Unix timestamp (seconds) into a local YYYY-MM-DD calendar key.
 */
export function epochSecondToLocalDateKey(epochSecond) {
  return formatLocalDateKey(new Date(epochSecond * 1000));
}

/**
 * Merge overlapping or adjacent half-open intervals `[startSec, endSec)`.
 */
export function mergeRanges(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const valid = ranges
    .filter(
      (r) =>
        Array.isArray(r) &&
        r.length === 2 &&
        Number.isFinite(r[0]) &&
        Number.isFinite(r[1]) &&
        r[0] < r[1]
    )
    .map((r) => [Math.floor(r[0]), Math.floor(r[1])])
    .sort((a, b) => a[0] - b[0]);

  if (valid.length === 0) return [];
  const merged = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = valid[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/**
 * Return the uncovered sub-intervals of `[targetStart, targetEnd)` after subtracting `coveredRanges`.
 */
export function subtractCoveredRanges(targetStart, targetEnd, coveredRanges) {
  const start = Math.floor(targetStart);
  const end = Math.floor(targetEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return [];

  const merged = mergeRanges(coveredRanges);
  const gaps = [];
  let cursor = start;

  for (const [cStart, cEnd] of merged) {
    if (cEnd <= cursor) continue;
    if (cStart >= end) break;
    if (cStart > cursor) {
      gaps.push([cursor, Math.min(cStart, end)]);
    }
    cursor = Math.max(cursor, cEnd);
    if (cursor >= end) break;
  }

  if (cursor < end) {
    gaps.push([cursor, end]);
  }

  return gaps;
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(createAbortError());
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(retryAfter) {
  if (!retryAfter) return 0;
  const seconds = Number.parseFloat(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
}

async function defaultFetchJson(url, { signal } = {}) {
  if (signal?.aborted) {
    throw createAbortError();
  }

  if (typeof chrome !== "undefined" && chrome?.runtime?.sendMessage) {
    const requestId = `req_${nextBridgeRequestSeq++}_${Date.now()}`;
    return await new Promise((resolve, reject) => {
      let settled = false;

      function onAbort() {
        if (settled) return;
        settled = true;
        try {
          chrome.runtime.sendMessage({ type: "au_abort_fetch", requestId }, () => {
            void chrome.runtime.lastError;
          });
        } catch (_) {
          // Ignore sendMessage failures on teardown
        }
        reject(createAbortError());
      }

      signal?.addEventListener?.("abort", onAbort, { once: true });

      try {
        chrome.runtime.sendMessage({ type: "au_fetch_json", url, requestId }, (resp) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (settled) return;
          settled = true;
          if (chrome.runtime.lastError || !resp) {
            resolve({ ok: false, status: 0, retryAfter: null, data: null });
            return;
          }
          if (resp.aborted) {
            reject(createAbortError());
            return;
          }
          resolve(resp);
        });
      } catch (_) {
        signal?.removeEventListener?.("abort", onAbort);
        if (settled) return;
        settled = true;
        resolve({ ok: false, status: 0, retryAfter: null, data: null });
      }
    });
  }

  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
    const retryAfter = resp.headers?.get?.("Retry-After") || null;
    if (!resp.ok) {
      return { ok: false, status: resp.status, retryAfter, data: null };
    }
    const data = await resp.json();
    return { ok: true, status: resp.status, retryAfter, data };
  } catch (err) {
    if (err?.name === "AbortError") {
      throw err;
    }
    return { ok: false, status: 0, retryAfter: null, data: null };
  }
}

function normalizeSubmission(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const [id, epochSecond, problemId, contestId, language, point, length, result, executionTime] =
      raw;
    if (typeof epochSecond !== "number" || !Number.isFinite(epochSecond)) return null;
    return {
      id: typeof id === "number" && Number.isFinite(id) ? id : null,
      epoch_second: epochSecond,
      problem_id: typeof problemId === "string" ? problemId : "",
      contest_id: typeof contestId === "string" ? contestId : "",
      language: typeof language === "string" ? language : "",
      point: typeof point === "number" && Number.isFinite(point) ? point : 0,
      length: typeof length === "number" && Number.isFinite(length) ? length : 0,
      result: typeof result === "string" ? result : "",
      execution_time:
        typeof executionTime === "number" && Number.isFinite(executionTime) ? executionTime : null,
    };
  }
  if (typeof raw !== "object") return null;
  const epochSecond =
    typeof raw.epoch_second === "number" && Number.isFinite(raw.epoch_second)
      ? raw.epoch_second
      : null;
  if (epochSecond == null) return null;
  const id = typeof raw.id === "number" && Number.isFinite(raw.id) ? raw.id : null;
  return {
    id,
    epoch_second: epochSecond,
    problem_id: typeof raw.problem_id === "string" ? raw.problem_id : "",
    contest_id: typeof raw.contest_id === "string" ? raw.contest_id : "",
    language: typeof raw.language === "string" ? raw.language : "",
    point: typeof raw.point === "number" && Number.isFinite(raw.point) ? raw.point : 0,
    length: typeof raw.length === "number" && Number.isFinite(raw.length) ? raw.length : 0,
    result: typeof raw.result === "string" ? raw.result : "",
    execution_time:
      typeof raw.execution_time === "number" && Number.isFinite(raw.execution_time)
        ? raw.execution_time
        : null,
  };
}

function packSubmission(sub) {
  return [
    sub.id,
    sub.epoch_second,
    sub.problem_id,
    sub.contest_id,
    sub.language,
    sub.point,
    sub.length,
    sub.result,
    sub.execution_time,
  ];
}

function submissionKey(sub) {
  if (sub.id != null) return `id:${sub.id}`;
  return `ep:${sub.epoch_second}|${sub.problem_id}|${sub.result}|${sub.point}`;
}

function createEmptyUserStore(username) {
  return {
    username,
    savedAt: 0,
    allTimeSolved: null,
    allTimeSolvedSavedAt: 0,
    coveredRanges: [],
    lastEpochSecond: 0,
    allTimeComplete: false,
    submissionsById: new Map(),
    sortedSubmissions: null,
  };
}

function hydrateUserStore(username, raw) {
  if (!raw || typeof raw !== "object") return null;
  const store = createEmptyUserStore(typeof raw.username === "string" ? raw.username : username);
  store.savedAt = typeof raw.savedAt === "number" ? raw.savedAt : 0;
  store.allTimeSolved =
    typeof raw.allTimeSolved === "number" && Number.isFinite(raw.allTimeSolved)
      ? raw.allTimeSolved
      : null;
  store.allTimeSolvedSavedAt =
    typeof raw.allTimeSolvedSavedAt === "number" ? raw.allTimeSolvedSavedAt : store.savedAt;
  store.coveredRanges = mergeRanges(raw.coveredRanges);
  store.lastEpochSecond = typeof raw.lastEpochSecond === "number" ? raw.lastEpochSecond : 0;
  store.allTimeComplete = Boolean(raw.allTimeComplete);

  if (Array.isArray(raw.submissions)) {
    for (const item of raw.submissions) {
      const sub = normalizeSubmission(item);
      if (!sub) continue;
      store.submissionsById.set(submissionKey(sub), sub);
      if (sub.epoch_second > store.lastEpochSecond) {
        store.lastEpochSecond = sub.epoch_second;
      }
    }
  }
  return store;
}

function serializeUserStore(store) {
  const packed = [];
  for (const sub of store.submissionsById.values()) {
    packed.push(packSubmission(sub));
  }
  return {
    username: store.username,
    savedAt: store.savedAt,
    allTimeSolved: store.allTimeSolved,
    allTimeSolvedSavedAt: store.allTimeSolvedSavedAt,
    coveredRanges: mergeRanges(store.coveredRanges),
    lastEpochSecond: store.lastEpochSecond,
    allTimeComplete: store.allTimeComplete,
    submissions: packed,
  };
}

function getSortedSubmissions(store) {
  if (!store.sortedSubmissions) {
    store.sortedSubmissions = Array.from(store.submissionsById.values()).sort(
      (a, b) => b.epoch_second - a.epoch_second || (b.id || 0) - (a.id || 0)
    );
  }
  return store.sortedSubmissions;
}

function upsertBatchIntoStore(store, batch) {
  let changed = false;
  for (const rawSub of batch) {
    const sub = normalizeSubmission(rawSub);
    if (!sub) continue;
    const key = submissionKey(sub);
    const prev = store.submissionsById.get(key);
    if (
      !prev ||
      prev.result !== sub.result ||
      prev.point !== sub.point ||
      prev.execution_time !== sub.execution_time
    ) {
      store.submissionsById.set(key, sub);
      changed = true;
    }
    if (sub.epoch_second > store.lastEpochSecond) {
      store.lastEpochSecond = sub.epoch_second;
    }
  }
  if (changed) {
    store.sortedSubmissions = null;
  }
  return changed;
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    function onAbort() {
      reject(createAbortError());
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Shared priority-aware serial request queue with in-flight URL deduplication
 * and exponential backoff retries. Ensures concurrent profile features never
 * burst `kenkoooo.com` simultaneously.
 */
function createApiScheduler({
  fetchJsonImpl,
  sleepImpl,
  nowImpl,
  randomImpl,
  pageDelayMs,
  maxRetries,
  baseBackoffMs,
}) {
  const queue = [];
  const inFlightByUrl = new Map();
  let running = false;
  let nextSlotAtMs = 0;
  let seq = 0;

  async function fetchJsonWithRetry(url, { signal } = {}) {
    let lastResult = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      let result;
      try {
        result = await fetchJsonImpl(url, { signal });
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        result = { ok: false, status: 0, retryAfter: null, data: null };
      }
      lastResult = result;
      if (result?.ok) return result;

      const status = result?.status ?? 0;
      const retryable =
        status === 0 ||
        status === 408 ||
        status === 429 ||
        status === 502 ||
        status === 503 ||
        status === 504;
      if (!retryable || attempt >= maxRetries) {
        return result;
      }
      const retryAfterMs = parseRetryAfterMs(result?.retryAfter);
      const jitter = 0.85 + 0.3 * randomImpl();
      const computedMs = Math.round(baseBackoffMs * 2 ** attempt * jitter);
      const delayMs = Math.max(retryAfterMs, computedMs);
      await sleepImpl(delayMs, signal);
    }
    return lastResult;
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
        const item = queue.shift();
        if (item.controller.signal.aborted) {
          continue;
        }

        if (pageDelayMs > 0) {
          const waitMs = nextSlotAtMs - nowImpl();
          if (waitMs > 0) {
            try {
              await sleepImpl(waitMs, item.controller.signal);
            } catch (err) {
              if (err?.name === "AbortError") continue;
              throw err;
            }
          }
        }

        if (item.controller.signal.aborted) {
          continue;
        }

        try {
          const resp = await fetchJsonWithRetry(item.url, { signal: item.controller.signal });
          nextSlotAtMs = nowImpl() + pageDelayMs;
          item.resolve(resp);
        } catch (err) {
          item.reject(err);
        }
      }
    } finally {
      running = false;
      if (queue.length > 0) {
        pump();
      }
    }
  }

  function scheduleApi(url, { priority = 1, signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    let entry = inFlightByUrl.get(url);
    if (!entry) {
      const controller = new AbortController();
      let resolveEntry;
      let rejectEntry;
      const promise = new Promise((resolve, reject) => {
        resolveEntry = resolve;
        rejectEntry = reject;
      });
      // Prevent unhandled rejection when all subscribers abort before entry settles
      promise.catch(() => {});

      entry = {
        url,
        priority,
        seq: seq++,
        controller,
        subscribers: 0,
        promise,
        resolve: (val) => {
          inFlightByUrl.delete(url);
          resolveEntry(val);
        },
        reject: (err) => {
          inFlightByUrl.delete(url);
          rejectEntry(err);
        },
      };
      inFlightByUrl.set(url, entry);
      queue.push(entry);
      pump();
    } else if (priority < entry.priority) {
      entry.priority = priority;
    }

    entry.subscribers += 1;
    const currentEntry = entry;

    return new Promise((resolve, reject) => {
      let done = false;

      function detachAndMaybeAbort() {
        currentEntry.subscribers = Math.max(0, currentEntry.subscribers - 1);
        if (currentEntry.subscribers === 0 && inFlightByUrl.get(url) === currentEntry) {
          inFlightByUrl.delete(url);
          const idx = queue.indexOf(currentEntry);
          if (idx !== -1) queue.splice(idx, 1);
          currentEntry.controller.abort();
        }
      }

      function onAbort() {
        if (done) return;
        done = true;
        detachAndMaybeAbort();
        reject(createAbortError());
      }

      signal?.addEventListener?.("abort", onAbort, { once: true });

      currentEntry.promise.then(
        (res) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (done) return;
          done = true;
          resolve(res);
        },
        (err) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (done) return;
          done = true;
          reject(err);
        }
      );
    });
  }

  function fetchResource(url, { signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    let entry = inFlightByUrl.get(url);
    if (!entry) {
      const controller = new AbortController();
      const promise = fetchJsonWithRetry(url, { signal: controller.signal }).finally(() => {
        if (inFlightByUrl.get(url)?.promise === promise) {
          inFlightByUrl.delete(url);
        }
      });
      promise.catch(() => {});
      entry = { controller, subscribers: 0, promise };
      inFlightByUrl.set(url, entry);
    }

    entry.subscribers += 1;
    const currentEntry = entry;

    return new Promise((resolve, reject) => {
      let done = false;

      function onAbort() {
        if (done) return;
        done = true;
        currentEntry.subscribers = Math.max(0, currentEntry.subscribers - 1);
        if (currentEntry.subscribers === 0 && inFlightByUrl.get(url) === currentEntry) {
          inFlightByUrl.delete(url);
          currentEntry.controller.abort();
        }
        reject(createAbortError());
      }

      signal?.addEventListener?.("abort", onAbort, { once: true });

      currentEntry.promise.then(
        (res) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (done) return;
          done = true;
          resolve(res);
        },
        (err) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (done) return;
          done = true;
          reject(err);
        }
      );
    });
  }

  return {
    scheduleApi,
    fetchResource,
  };
}

/**
 * Unified client for AtCoder Problems API v3 (`kenkoooo.com`).
 * Shares a single per-user submission store, interval coverage tracker,
 * and priority-paced request scheduler across Activity Heatmap,
 * Problem Ratings, and User Submissions.
 */
export function createProblemsClient({
  fetchJsonImpl = defaultFetchJson,
  chromeStorage = undefined,
  localStorageImpl = undefined,
  nowImpl = () => Date.now(),
  sleepImpl = defaultSleep,
  randomImpl = Math.random,
  toDateKey = epochSecondToLocalDateKey,
  cacheTtlMs = DEFAULT_ACTIVITY_CACHE_TTL_MS,
  modelsCacheTtlMs = DEFAULT_MODELS_CACHE_TTL_MS,
  submissionsCacheTtlMs = DEFAULT_SUBMISSIONS_CACHE_TTL_MS,
  maxCachedUsers = DEFAULT_MAX_CACHED_USERS,
  pageDelayMs = DEFAULT_PAGE_DELAY_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxPagesPerGap = MAX_PAGES_PER_GAP,
  maxAllTimePages = MAX_ALL_TIME_PAGES,
} = {}) {
  const kvStore = createKvStore({ chromeStorage, localStorageImpl });
  const scheduler = createApiScheduler({
    fetchJsonImpl,
    sleepImpl,
    nowImpl,
    randomImpl,
    pageDelayMs,
    maxRetries,
    baseBackoffMs,
  });

  const userMemoryCache = new Map();
  const activeIntervalTasksByUser = new Map();
  const userListeners = new Map();
  let userLruIndex = null;
  let modelsMemoryCache = null;
  let problemTitlesMemoryCache = null;
  let persistChain = Promise.resolve();

  function getUserKey(username) {
    return `${USER_STORE_PREFIX}${username.toLowerCase()}`;
  }

  function emitUserUpdate(username, store) {
    const lower = username.toLowerCase();
    const listeners = userListeners.get(lower);
    if (!listeners || listeners.size === 0) return;
    for (const listener of listeners) {
      try {
        listener(store);
      } catch (_) {
        // Isolate subscriber errors
      }
    }
  }

  function subscribeUser(username, listener) {
    const lower = username.toLowerCase();
    let set = userListeners.get(lower);
    if (!set) {
      set = new Set();
      userListeners.set(lower, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) userListeners.delete(lower);
    };
  }

  function readUserLruIndexSync() {
    if (Array.isArray(userLruIndex)) return userLruIndex;
    const raw = kvStore.getSync(USER_STORE_INDEX_KEY);
    userLruIndex = Array.isArray(raw) ? raw.filter((u) => typeof u === "string") : [];
    return userLruIndex;
  }

  function evictOldestUserSync(excludeLower) {
    const index = readUserLruIndexSync();
    const targetIdx = index.findIndex((u) => u !== excludeLower);
    if (targetIdx === -1) return false;
    const [evicted] = index.splice(targetIdx, 1);
    userMemoryCache.delete(evicted);
    kvStore.removeSync(getUserKey(evicted));
    kvStore.setSync(USER_STORE_INDEX_KEY, index);
    return true;
  }

  async function evictOldestUserAsync(excludeLower) {
    const index = readUserLruIndexSync();
    const targetIdx = index.findIndex((u) => u !== excludeLower);
    if (targetIdx === -1) return false;
    const [evicted] = index.splice(targetIdx, 1);
    userMemoryCache.delete(evicted);
    await kvStore.remove(getUserKey(evicted));
    await kvStore.set(USER_STORE_INDEX_KEY, index);
    return true;
  }

  function touchUserInLruMemory(lower) {
    const index = readUserLruIndexSync().filter((u) => u !== lower);
    index.push(lower);
    const evictedKeys = [];
    while (index.length > maxCachedUsers) {
      const evicted = index.shift();
      if (evicted && evicted !== lower) {
        userMemoryCache.delete(evicted);
        evictedKeys.push(evicted);
      }
    }
    userLruIndex = index;
    return { index: [...index], evictedKeys };
  }

  function getOrReadUserStore(username) {
    const lower = username.toLowerCase();
    if (userMemoryCache.has(lower)) {
      return userMemoryCache.get(lower);
    }
    if (!kvStore.isAsync) {
      const raw = kvStore.getSync(getUserKey(username));
      const hydrated = hydrateUserStore(username, raw);
      if (hydrated) {
        userMemoryCache.set(lower, hydrated);
        return hydrated;
      }
    }
    return null;
  }

  function getOrCreateUserStore(username) {
    const existing = getOrReadUserStore(username);
    if (existing) return existing;
    const store = createEmptyUserStore(username);
    userMemoryCache.set(username.toLowerCase(), store);
    return store;
  }

  function persistUserStore(username, store) {
    const lower = username.toLowerCase();
    userMemoryCache.set(lower, store);
    const serialized = serializeUserStore(store);

    if (!kvStore.isAsync) {
      const key = getUserKey(username);
      let stored = false;
      for (let attempt = 0; attempt <= maxCachedUsers; attempt++) {
        if (kvStore.setSync(key, serialized)) {
          stored = true;
          break;
        }
        if (!evictOldestUserSync(lower)) break;
      }
      if (stored) {
        const { index, evictedKeys } = touchUserInLruMemory(lower);
        for (const evicted of evictedKeys) {
          kvStore.removeSync(getUserKey(evicted));
        }
        kvStore.setSync(USER_STORE_INDEX_KEY, index);
      }
      return;
    }

    const { index, evictedKeys } = touchUserInLruMemory(lower);
    persistChain = persistChain.then(async () => {
      const key = getUserKey(username);
      let stored = false;
      for (let attempt = 0; attempt <= maxCachedUsers; attempt++) {
        if (await kvStore.set(key, serialized)) {
          stored = true;
          break;
        }
        if (!(await evictOldestUserAsync(lower))) break;
      }
      if (stored) {
        if (evictedKeys.length > 0) {
          await kvStore.remove(evictedKeys.map((u) => getUserKey(u)));
        }
        await kvStore.set(USER_STORE_INDEX_KEY, index);
      }
    });
  }

  /**
   * Batch-hydrate `chrome.storage.local` entries for `username` plus shared
   * resource caches into memory so profile widgets paint immediately with 0 flicker.
   */
  async function preload(username) {
    if (!kvStore.isAsync) return;
    const lower = typeof username === "string" ? username.toLowerCase() : "";
    const keys = [
      USER_STORE_INDEX_KEY,
      PROBLEM_MODELS_CACHE_KEY,
      PROBLEMS_LIST_CACHE_KEY,
      LEGACY_MIGRATED_KEY,
    ];
    if (lower) {
      keys.push(getUserKey(lower));
    }

    const items = await kvStore.getMany(keys);

    if (Array.isArray(items[USER_STORE_INDEX_KEY])) {
      userLruIndex = items[USER_STORE_INDEX_KEY].filter((u) => typeof u === "string");
    } else if (!Array.isArray(userLruIndex)) {
      userLruIndex = [];
    }

    if (lower && !userMemoryCache.has(lower) && items[getUserKey(lower)]) {
      const hydrated = hydrateUserStore(username, items[getUserKey(lower)]);
      if (hydrated) {
        userMemoryCache.set(lower, hydrated);
      }
    }

    if (!modelsMemoryCache && items[PROBLEM_MODELS_CACHE_KEY]?.difficulties) {
      const parsed = items[PROBLEM_MODELS_CACHE_KEY];
      modelsMemoryCache = {
        savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
        difficulties: { ...parsed.difficulties },
      };
    }

    if (!problemTitlesMemoryCache && items[PROBLEMS_LIST_CACHE_KEY]?.titles) {
      const parsed = items[PROBLEMS_LIST_CACHE_KEY];
      problemTitlesMemoryCache = {
        savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
        titles: parsed.titles,
      };
    }

    if (!items[LEGACY_MIGRATED_KEY]) {
      cleanupLegacyLocalStorage(LEGACY_LOCALSTORAGE_PREFIXES, LEGACY_LOCALSTORAGE_KEYS);
      await kvStore.set(LEGACY_MIGRATED_KEY, true);
    }
  }

  function hasRecentCoverage(store, nowMs, ttlMs) {
    if (store.savedAt <= 0 || nowMs - store.savedAt > ttlMs) return false;
    const savedAtSec = Math.floor(store.savedAt / 1000);
    return store.coveredRanges.some(
      ([, end]) => end >= Math.max(0, savedAtSec - CRAWL_LAG_BUFFER_SEC - 60)
    );
  }

  function getEffectiveCoverage(store, nowMs, ttlMs, { bypassTtl = false } = {}) {
    if (bypassTtl) return store.coveredRanges;
    if (!hasRecentCoverage(store, nowMs, ttlMs)) return store.coveredRanges;
    const savedAtSec = Math.floor(store.savedAt / 1000);
    const nowSec = Math.floor(nowMs / 1000);
    return mergeRanges([
      ...store.coveredRanges,
      [Math.max(0, savedAtSec - CRAWL_LAG_BUFFER_SEC - 1), nowSec + 1],
    ]);
  }

  function computeOldestLoadedSecond(store) {
    if (store.allTimeComplete) return 0;
    if (store.coveredRanges.length === 0) return null;
    const nowSec = Math.floor(nowImpl() / 1000);
    const refSec = store.savedAt > 0 ? Math.floor(store.savedAt / 1000) : nowSec;
    const recentThreshold = Math.max(0, refSec - CRAWL_LAG_BUFFER_SEC - 60);
    const lastRange = store.coveredRanges[store.coveredRanges.length - 1];
    if (lastRange[1] >= recentThreshold) {
      return lastRange[0];
    }
    return null;
  }

  function buildActivityRecord(store) {
    if (!store) return null;
    const dailySets = new Map();
    const allSolved = new Set();

    for (const sub of store.submissionsById.values()) {
      if (sub.result !== "AC" || !sub.problem_id) continue;
      allSolved.add(sub.problem_id);
      const dayKey = toDateKey(sub.epoch_second);
      let set = dailySets.get(dayKey);
      if (!set) {
        set = new Set();
        dailySets.set(dayKey, set);
      }
      set.add(sub.problem_id);
    }

    const dailyProblems = {};
    for (const [dayKey, set] of dailySets.entries()) {
      dailyProblems[dayKey] = Array.from(set);
    }

    return {
      username: store.username,
      savedAt: store.savedAt,
      allTimeSolved:
        store.allTimeSolved != null
          ? store.allTimeSolved
          : store.allTimeComplete
            ? allSolved.size
            : null,
      coveredRanges: store.coveredRanges.map((r) => [...r]),
      dailyProblems,
    };
  }

  function buildSolvedProblemsRecord(store) {
    if (!store) return null;
    const solved = new Set();
    for (const sub of store.submissionsById.values()) {
      if (sub.result === "AC" && sub.problem_id) {
        solved.add(sub.problem_id);
      }
    }
    return {
      username: store.username,
      savedAt: store.savedAt,
      lastEpochSecond: store.lastEpochSecond,
      complete: store.allTimeComplete,
      problemIds: Array.from(solved),
    };
  }

  function buildUserSubmissionsRecord(store) {
    if (!store) return null;
    return {
      username: store.username,
      savedAt: store.savedAt,
      lastEpochSecond: store.lastEpochSecond,
      oldestLoadedSecond: computeOldestLoadedSecond(store),
      complete: store.allTimeComplete,
      submissions: getSortedSubmissions(store).slice(),
    };
  }

  function readCachedActivity(username) {
    if (!username) return null;
    const store = getOrReadUserStore(username);
    return buildActivityRecord(store);
  }

  function readCachedSolvedProblems(username) {
    if (!username) return null;
    const store = getOrReadUserStore(username);
    return buildSolvedProblemsRecord(store);
  }

  function readCachedUserSubmissions(username) {
    if (!username) return null;
    const store = getOrReadUserStore(username);
    return buildUserSubmissionsRecord(store);
  }

  function computeHeadRefreshStart(store) {
    let earliestPending = null;
    for (const sub of store.submissionsById.values()) {
      if (isPendingResult(sub.result)) {
        if (earliestPending == null || sub.epoch_second < earliestPending) {
          earliestPending = sub.epoch_second;
        }
      }
    }

    let tailStart = 0;
    if (store.lastEpochSecond > 0) {
      tailStart = Math.max(0, store.lastEpochSecond - CRAWL_LAG_BUFFER_SEC);
    } else if (store.savedAt > 0) {
      tailStart = Math.max(0, Math.floor(store.savedAt / 1000) - CRAWL_LAG_BUFFER_SEC);
    }

    return earliestPending != null ? Math.min(tailStart, earliestPending) : tailStart;
  }

  function getUserActiveTasks(lower) {
    let tasks = activeIntervalTasksByUser.get(lower);
    if (!tasks) {
      tasks = [];
      activeIntervalTasksByUser.set(lower, tasks);
    }
    return tasks;
  }

  function updateAllTimeCompleteFlag(store) {
    const nowSec = Math.floor(nowImpl() / 1000);
    const refSec = store.savedAt > 0 ? Math.floor(store.savedAt / 1000) : nowSec;
    const recentThreshold = Math.max(0, refSec - CRAWL_LAG_BUFFER_SEC - 60);
    if (
      store.coveredRanges.length > 0 &&
      store.coveredRanges[0][0] === 0 &&
      store.coveredRanges[0][1] >= recentThreshold
    ) {
      store.allTimeComplete = true;
    }
  }

  /**
   * Fetch one contiguous half-open interval `[gapStart, gapEnd)` for `username`,
   * updating `store` and `coveredRanges` progressively after each 500-item page.
   */
  async function paginateInterval(
    username,
    store,
    gapStart,
    gapEnd,
    { priority = 1, maxPages = maxPagesPerGap, signal, onProgress } = {}
  ) {
    let cursor = Math.max(0, Math.floor(gapStart));
    let pagesFetched = 0;
    let fetchedRequests = 0;
    let hadError = false;
    let completed = false;
    let reachedEndOfHistory = false;

    while (cursor < gapEnd && pagesFetched < maxPages) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      const url = `${API_BASE}/user/submissions?user=${encodeURIComponent(username)}&from_second=${cursor}`;
      fetchedRequests += 1;
      pagesFetched += 1;

      const resp = await scheduler.scheduleApi(url, { priority, signal });
      if (!resp?.ok || !Array.isArray(resp.data)) {
        hadError = true;
        break;
      }

      const nowSec = Math.floor(nowImpl() / 1000);
      const safeRecentEndSec = Math.max(0, nowSec - CRAWL_LAG_BUFFER_SEC);
      const batch = resp.data;

      if (batch.length === 0) {
        completed = true;
        reachedEndOfHistory = true;
        const coveredEnd = Math.max(Math.min(gapEnd, safeRecentEndSec), safeRecentEndSec);
        if (coveredEnd > gapStart) {
          store.coveredRanges = mergeRanges([...store.coveredRanges, [gapStart, coveredEnd]]);
        }
        updateAllTimeCompleteFlag(store);
        persistUserStore(username, store);
        emitUserUpdate(username, store);
        onProgress?.(store);
        break;
      }

      upsertBatchIntoStore(store, batch);

      const lastSub = batch[batch.length - 1];
      const lastEpoch = typeof lastSub?.epoch_second === "number" ? lastSub.epoch_second : null;

      if (lastEpoch == null || batch.length < SUBMISSIONS_PAGE_SIZE) {
        completed = true;
        reachedEndOfHistory = true;
        const coveredEnd = Math.max(Math.min(gapEnd, safeRecentEndSec), safeRecentEndSec);
        if (coveredEnd > gapStart) {
          store.coveredRanges = mergeRanges([...store.coveredRanges, [gapStart, coveredEnd]]);
        }
        updateAllTimeCompleteFlag(store);
        persistUserStore(username, store);
        emitUserUpdate(username, store);
        onProgress?.(store);
        break;
      }

      if (lastEpoch >= gapEnd) {
        completed = true;
        const coveredEnd = Math.min(gapEnd, safeRecentEndSec);
        if (coveredEnd > gapStart) {
          store.coveredRanges = mergeRanges([...store.coveredRanges, [gapStart, coveredEnd]]);
        }
        updateAllTimeCompleteFlag(store);
        persistUserStore(username, store);
        emitUserUpdate(username, store);
        onProgress?.(store);
        break;
      }

      // Advance cursor safely: re-read boundary second when progress was made
      // so same-second submissions across the 500-item page boundary are never dropped.
      const nextCursor = lastEpoch > cursor ? lastEpoch : lastEpoch + 1;
      if (lastEpoch > gapStart) {
        const partialCoveredEnd = Math.min(lastEpoch, safeRecentEndSec);
        if (partialCoveredEnd > gapStart) {
          store.coveredRanges = mergeRanges([
            ...store.coveredRanges,
            [gapStart, partialCoveredEnd],
          ]);
        }
      }
      persistUserStore(username, store);
      emitUserUpdate(username, store);
      onProgress?.(store);
      cursor = nextCursor;
    }

    return {
      ok: !hadError && completed,
      hadError,
      completed,
      reachedPageCap: !hadError && !completed && pagesFetched >= maxPages,
      reachedEndOfHistory,
      fetchedRequests,
    };
  }

  /**
   * Coordinate fetching `[startSec, endSec)` across concurrent callers for the same user.
   * Deduplicates overlapping in-flight intervals so Activity Heatmap, Problem Ratings,
   * and User Submissions never fetch the same time range twice.
   */
  async function syncIntervals(
    username,
    store,
    gaps,
    { priority = 1, maxPages = maxPagesPerGap, signal, onProgress } = {}
  ) {
    const lower = username.toLowerCase();
    const activeTasks = getUserActiveTasks(lower);
    let totalFetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;

    const myTasks = [];
    const awaitedSiblingTasks = [];

    for (const [rawStart, rawEnd] of gaps) {
      const claimedRanges = activeTasks.map((t) => [t.start, t.end]);
      const unclaimedSubGaps = subtractCoveredRanges(rawStart, rawEnd, claimedRanges);

      for (const task of activeTasks) {
        if (task.end > rawStart && task.start < rawEnd && !awaitedSiblingTasks.includes(task)) {
          awaitedSiblingTasks.push(task);
        }
      }

      for (const [subStart, subEnd] of unclaimedSubGaps) {
        const task = { start: subStart, end: subEnd, promise: null };
        task.promise = paginateInterval(username, store, subStart, subEnd, {
          priority,
          maxPages,
          signal,
          onProgress,
        }).finally(() => {
          const idx = activeTasks.indexOf(task);
          if (idx !== -1) activeTasks.splice(idx, 1);
        });
        activeTasks.push(task);
        myTasks.push(task);
      }
    }

    for (const task of myTasks) {
      const res = await task.promise;
      totalFetchedRequests += res.fetchedRequests;
      if (res.hadError) hadError = true;
      if (res.reachedPageCap) hitPageCap = true;
    }

    // Wait for overlapping sibling intervals (respecting our own abort signal)
    if (awaitedSiblingTasks.length > 0) {
      await Promise.all(
        awaitedSiblingTasks.map((task) =>
          waitWithSignal(
            task.promise.catch(() => null),
            signal
          )
        )
      );
      // If a sibling aborted or failed before covering its slice, finish any remaining gaps
      if (!signal?.aborted && !hadError) {
        const nowSec = Math.floor(nowImpl() / 1000);
        const safeRecentEndSec = Math.max(0, nowSec - CRAWL_LAG_BUFFER_SEC);
        for (const [rawStart, rawEnd] of gaps) {
          const clampedEnd = Math.min(rawEnd, safeRecentEndSec);
          if (clampedEnd <= rawStart) continue;
          const leftover = subtractCoveredRanges(rawStart, clampedEnd, store.coveredRanges);
          for (const [leftStart, leftEnd] of leftover) {
            const res = await paginateInterval(username, store, leftStart, leftEnd, {
              priority,
              maxPages,
              signal,
              onProgress,
            });
            totalFetchedRequests += res.fetchedRequests;
            if (res.hadError) hadError = true;
            if (res.reachedPageCap) hitPageCap = true;
          }
        }
      }
    }

    return {
      ok: !hadError && !hitPageCap,
      hadError,
      hitPageCap,
      fetchedRequests: totalFetchedRequests,
    };
  }

  async function fetchAllTimeSolved(username, { priority = 0, signal } = {}) {
    const url = `${API_BASE}/user/ac_rank?user=${encodeURIComponent(username)}`;
    const result = await scheduler.scheduleApi(url, { priority, signal });
    if (!result?.ok || !result.data || typeof result.data.count !== "number") {
      if (result?.status === 404) {
        return { ok: true, count: 0 };
      }
      return { ok: false, count: null, status: result?.status ?? 0 };
    }
    return { ok: true, count: result.data.count };
  }

  /**
   * Ensure the user's unified cache covers `[startSec, endSec)` and (optionally)
   * refresh all-time solved count if missing or past the 12-hour TTL.
   */
  async function ensureRangeLoaded(
    username,
    {
      startSec,
      endSec,
      includeAllTime = true,
      forceRefresh = false,
      signal,
      onFetchStart,
      onProgress,
    } = {}
  ) {
    const nowMs = nowImpl();
    const nowSec = Math.floor(nowMs / 1000);
    const safeRecentEndSec = Math.max(0, nowSec - CRAWL_LAG_BUFFER_SEC);
    const targetStart = Math.max(0, Math.floor(startSec));
    const targetEnd = Math.max(targetStart, Math.floor(endSec));

    const store = getOrCreateUserStore(username);

    const isAllTimeFresh =
      !forceRefresh &&
      store.allTimeSolved != null &&
      store.allTimeSolvedSavedAt > 0 &&
      nowMs - store.allTimeSolvedSavedAt <= cacheTtlMs;

    const effectiveCoverage = getEffectiveCoverage(store, nowMs, cacheTtlMs, {
      bypassTtl: forceRefresh,
    });

    let gaps;
    if (forceRefresh) {
      if (targetEnd >= safeRecentEndSec && store.coveredRanges.length > 0) {
        // Refreshing a rolling/current window: fill uncovered gaps + refresh recent delta tail
        const missing = subtractCoveredRanges(targetStart, targetEnd, store.coveredRanges);
        const tailStart = Math.max(targetStart, computeHeadRefreshStart(store));
        gaps = mergeRanges([...missing, [tailStart, targetEnd]]);
      } else {
        gaps = [[targetStart, targetEnd]];
      }
    } else {
      gaps = subtractCoveredRanges(targetStart, targetEnd, effectiveCoverage);
    }

    const needsAllTime = includeAllTime && !isAllTimeFresh;

    if (gaps.length === 0 && !needsAllTime) {
      return {
        ok: true,
        record: buildActivityRecord(store),
        fetchedRequests: 0,
        fromCache: true,
      };
    }

    onFetchStart?.();

    let fetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;

    // Schedule `ac_rank` (priority 0) and interval sync (priority 1) together so
    // the requested range is claimed synchronously before any concurrent all-time backfill.
    const allTimePromise = needsAllTime
      ? (async () => {
          fetchedRequests += 1;
          const acResult = await fetchAllTimeSolved(username, { priority: 0, signal });
          if (acResult.ok && typeof acResult.count === "number") {
            store.allTimeSolved = acResult.count;
            store.allTimeSolvedSavedAt = nowImpl();
            persistUserStore(username, store);
            emitUserUpdate(username, store);
            onProgress?.(buildActivityRecord(store));
          } else {
            hadError = true;
          }
        })()
      : Promise.resolve();

    const rangePromise =
      gaps.length > 0
        ? syncIntervals(username, store, gaps, {
            priority: 1,
            maxPages: maxPagesPerGap,
            signal,
            onProgress: (updatedStore) => {
              onProgress?.(buildActivityRecord(updatedStore));
            },
          }).then((syncRes) => {
            fetchedRequests += syncRes.fetchedRequests;
            if (syncRes.hadError) hadError = true;
            if (syncRes.hitPageCap) hitPageCap = true;
          })
        : Promise.resolve();

    await Promise.all([allTimePromise, rangePromise]);

    if (!hadError && !hitPageCap) {
      if (targetEnd >= safeRecentEndSec || needsAllTime) {
        store.savedAt = nowImpl();
      }
      updateAllTimeCompleteFlag(store);
    }

    persistUserStore(username, store);
    emitUserUpdate(username, store);

    return {
      ok: !hadError && !hitPageCap,
      record: buildActivityRecord(store),
      fetchedRequests,
      fromCache: false,
    };
  }

  /**
   * Ensure the user's all-time submissions (`[0, now)`) are loaded in the unified store
   * and return the derived unique accepted `problem_id` record.
   * Automatically skips intervals already covered or currently being fetched by other widgets.
   */
  async function ensureAllTimeSolvedProblemsLoaded(
    username,
    { forceRefresh = false, signal, onFetchStart, onProgress } = {}
  ) {
    const nowMs = nowImpl();
    const nowSec = Math.floor(nowMs / 1000);

    const store = getOrCreateUserStore(username);

    const isFresh =
      !forceRefresh &&
      store.allTimeComplete &&
      store.savedAt > 0 &&
      nowMs - store.savedAt <= cacheTtlMs;

    if (isFresh) {
      return {
        ok: true,
        record: buildSolvedProblemsRecord(store),
        fetchedRequests: 0,
        fromCache: true,
      };
    }

    onFetchStart?.();

    const targetEnd = nowSec + 1;
    let gaps;
    if (store.allTimeComplete) {
      // Incremental head refresh from lastEpochSecond - CRAWL_LAG_BUFFER_SEC (or earliest pending)
      const refreshStart = computeHeadRefreshStart(store);
      gaps = [[refreshStart, targetEnd]];
    } else {
      const effectiveCoverage = getEffectiveCoverage(store, nowMs, cacheTtlMs, {
        bypassTtl: forceRefresh,
      });
      gaps = subtractCoveredRanges(0, targetEnd, effectiveCoverage);
      if (forceRefresh && store.coveredRanges.length > 0) {
        const refreshStart = computeHeadRefreshStart(store);
        gaps = mergeRanges([...gaps, [refreshStart, targetEnd]]);
      }
    }

    const syncRes = await syncIntervals(username, store, gaps, {
      priority: 2,
      maxPages: maxAllTimePages,
      signal,
      onProgress: (updatedStore) => {
        onProgress?.(buildSolvedProblemsRecord(updatedStore));
      },
    });

    if (syncRes.ok) {
      store.savedAt = nowImpl();
      store.allTimeComplete = true;
      updateAllTimeCompleteFlag(store);
    }

    persistUserStore(username, store);
    emitUserUpdate(username, store);

    return {
      ok: syncRes.ok,
      record: buildSolvedProblemsRecord(store),
      fetchedRequests: syncRes.fetchedRequests,
      fromCache: false,
    };
  }

  function nextOlderWindowStart(currentOldestSec, nowSec) {
    if (currentOldestSec === 0) return 0;
    if (currentOldestSec == null) {
      return Math.max(0, nowSec - LOOKBACK_STEPS_SEC[0]);
    }
    const elapsed = Math.max(0, nowSec - currentOldestSec);
    for (const step of LOOKBACK_STEPS_SEC) {
      if (step > elapsed + DAY_SEC) {
        return Math.max(0, nowSec - step);
      }
    }
    // Step backward in 2-year chunks until AtCoder's launch year (2012), then 0.
    const nextChunk = currentOldestSec - 730 * DAY_SEC;
    if (nextChunk <= ATCODER_LAUNCH_EPOCH_SEC) {
      return 0;
    }
    return nextChunk;
  }

  /**
   * Load the user's most recent submissions using expanding backward time windows
   * (`30d -> 180d -> 1y -> 2y -> 4y -> ... -> 0`) until at least `minCount` submissions are loaded.
   * Reuses any intervals already fetched by Activity Heatmap or Problem Ratings.
   */
  async function ensureRecentUserSubmissionsLoaded(
    username,
    { minCount = 25, forceRefresh = false, signal, onFetchStart, onProgress } = {}
  ) {
    const nowMs = nowImpl();
    const nowSec = Math.floor(nowMs / 1000);

    const store = getOrCreateUserStore(username);

    const currentOldest = computeOldestLoadedSecond(store);
    const hasEnough = store.submissionsById.size >= minCount || currentOldest === 0;
    const isFresh =
      !forceRefresh &&
      hasEnough &&
      store.savedAt > 0 &&
      nowMs - store.savedAt <= submissionsCacheTtlMs;

    if (isFresh) {
      return {
        ok: true,
        record: buildUserSubmissionsRecord(store),
        fetchedRequests: 0,
        fromCache: true,
      };
    }

    onFetchStart?.();

    let fetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;

    // 1. If we already have a recent window loaded (including a 0-submission user with savedAt > 0),
    // refresh the head incrementally first.
    if (currentOldest != null) {
      const refreshStart = computeHeadRefreshStart(store);
      const headRes = await syncIntervals(username, store, [[refreshStart, nowSec + 1]], {
        priority: 0,
        maxPages: maxPagesPerGap,
        signal,
        onProgress: (updatedStore) => {
          onProgress?.(buildUserSubmissionsRecord(updatedStore));
        },
      });
      fetchedRequests += headRes.fetchedRequests;
      if (headRes.hadError) hadError = true;
      if (headRes.hitPageCap) hitPageCap = true;
    }

    // 2. Step backward in time windows until we have at least `minCount` submissions or reach 0.
    while (!hadError && !hitPageCap && store.submissionsById.size < minCount) {
      const prevOldest = computeOldestLoadedSecond(store);
      if (prevOldest === 0) break;

      const nextStart = nextOlderWindowStart(prevOldest, nowSec);
      const windowEnd = prevOldest != null ? prevOldest : nowSec + 1;
      const gaps = subtractCoveredRanges(nextStart, windowEnd, store.coveredRanges);
      if (gaps.length === 0) {
        if (nextStart === 0) {
          store.allTimeComplete = true;
          updateAllTimeCompleteFlag(store);
        }
        break;
      }

      const stepRes = await syncIntervals(username, store, gaps, {
        priority: 0,
        maxPages: maxPagesPerGap,
        signal,
        onProgress: (updatedStore) => {
          onProgress?.(buildUserSubmissionsRecord(updatedStore));
        },
      });
      fetchedRequests += stepRes.fetchedRequests;
      if (stepRes.hadError) hadError = true;
      if (stepRes.hitPageCap) hitPageCap = true;
      if (stepRes.ok && nextStart === 0) {
        store.allTimeComplete = true;
      }
    }

    if (!hadError && !hitPageCap) {
      store.savedAt = nowImpl();
      updateAllTimeCompleteFlag(store);
    }

    persistUserStore(username, store);
    emitUserUpdate(username, store);

    return {
      ok: !hadError && !hitPageCap,
      record: buildUserSubmissionsRecord(store),
      fetchedRequests,
      fromCache: false,
    };
  }

  /**
   * Step backward one or more time windows to load at least `targetAdditional` older submissions.
   * Deliberately does NOT touch `store.savedAt` so head freshness TTL stays accurate.
   */
  async function loadOlderUserSubmissions(
    username,
    { targetAdditional = 25, signal, onFetchStart, onProgress } = {}
  ) {
    const nowSec = Math.floor(nowImpl() / 1000);
    const store = getOrCreateUserStore(username);

    if (computeOldestLoadedSecond(store) === 0) {
      return {
        ok: true,
        record: buildUserSubmissionsRecord(store),
        fetchedRequests: 0,
        fromCache: true,
      };
    }

    onFetchStart?.();

    const initialCount = store.submissionsById.size;
    let fetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;

    while (
      !hadError &&
      !hitPageCap &&
      store.submissionsById.size - initialCount < targetAdditional
    ) {
      const prevOldest = computeOldestLoadedSecond(store);
      if (prevOldest === 0) break;

      const nextStart = nextOlderWindowStart(prevOldest, nowSec);
      const windowEnd = prevOldest != null ? prevOldest : nowSec + 1;
      const gaps = subtractCoveredRanges(nextStart, windowEnd, store.coveredRanges);

      if (gaps.length === 0) {
        if (nextStart === 0) {
          store.allTimeComplete = true;
          break;
        }
        break;
      }

      const stepRes = await syncIntervals(username, store, gaps, {
        priority: 0,
        maxPages: maxPagesPerGap,
        signal,
        onProgress: (updatedStore) => {
          onProgress?.(buildUserSubmissionsRecord(updatedStore));
        },
      });
      fetchedRequests += stepRes.fetchedRequests;
      if (stepRes.hadError) hadError = true;
      if (stepRes.hitPageCap) hitPageCap = true;
      if (stepRes.ok && nextStart === 0) {
        store.allTimeComplete = true;
      }
    }

    updateAllTimeCompleteFlag(store);
    persistUserStore(username, store);
    emitUserUpdate(username, store);

    return {
      ok: !hadError && !hitPageCap,
      record: buildUserSubmissionsRecord(store),
      fetchedRequests,
      fromCache: false,
    };
  }

  function readCachedProblemModels() {
    if (modelsMemoryCache) {
      return {
        savedAt: modelsMemoryCache.savedAt,
        difficulties: { ...modelsMemoryCache.difficulties },
      };
    }
    if (!kvStore.isAsync) {
      const parsed = kvStore.getSync(PROBLEM_MODELS_CACHE_KEY);
      if (parsed && typeof parsed === "object" && parsed.difficulties) {
        modelsMemoryCache = {
          savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
          difficulties: { ...parsed.difficulties },
        };
        return {
          savedAt: modelsMemoryCache.savedAt,
          difficulties: { ...modelsMemoryCache.difficulties },
        };
      }
    }
    return null;
  }

  function persistProblemModels(difficulties, savedAt) {
    const record = { savedAt, difficulties: { ...difficulties } };
    modelsMemoryCache = record;
    if (!kvStore.isAsync) {
      kvStore.setSync(PROBLEM_MODELS_CACHE_KEY, record);
    } else {
      persistChain = persistChain.then(() => kvStore.set(PROBLEM_MODELS_CACHE_KEY, record));
    }
    return record;
  }

  /**
   * Fetch and cache Kenkoooo's `problem-models.json` as a compact `{ [problemId]: difficulty }` map.
   */
  async function ensureProblemModelsLoaded({ forceRefresh = false, signal } = {}) {
    const nowMs = nowImpl();
    const cached = readCachedProblemModels();
    const isFresh =
      !forceRefresh &&
      cached != null &&
      cached.savedAt > 0 &&
      nowMs - cached.savedAt <= modelsCacheTtlMs;

    if (isFresh) {
      return { ok: true, difficulties: cached.difficulties, fromCache: true };
    }

    const resp = await scheduler.fetchResource(PROBLEM_MODELS_URL, { signal });
    if (!resp?.ok || !resp.data || typeof resp.data !== "object") {
      if (cached) {
        return { ok: false, difficulties: cached.difficulties, fromCache: true };
      }
      return { ok: false, difficulties: {}, fromCache: false };
    }

    const difficulties = {};
    for (const [problemId, model] of Object.entries(resp.data)) {
      if (model && typeof model.difficulty === "number" && Number.isFinite(model.difficulty)) {
        difficulties[problemId] = model.difficulty;
      }
    }

    persistProblemModels(difficulties, nowMs);
    return { ok: true, difficulties, fromCache: false };
  }

  function readCachedProblemTitles() {
    if (problemTitlesMemoryCache) {
      return problemTitlesMemoryCache;
    }
    if (!kvStore.isAsync) {
      const parsed = kvStore.getSync(PROBLEMS_LIST_CACHE_KEY);
      if (parsed && typeof parsed === "object" && typeof parsed.titles === "object") {
        problemTitlesMemoryCache = {
          savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
          titles: parsed.titles,
        };
        return problemTitlesMemoryCache;
      }
    }
    return null;
  }

  function persistProblemTitles(titles, savedAt) {
    const record = { savedAt, titles };
    problemTitlesMemoryCache = record;
    if (!kvStore.isAsync) {
      kvStore.setSync(PROBLEMS_LIST_CACHE_KEY, record);
    } else {
      persistChain = persistChain.then(() => kvStore.set(PROBLEMS_LIST_CACHE_KEY, record));
    }
    return record;
  }

  /**
   * Fetch and cache `problems.json` mapping `problem_id` -> display title (e.g. `A - Inch`).
   */
  async function ensureProblemTitlesLoaded({ forceRefresh = false, signal } = {}) {
    const nowMs = nowImpl();
    const cached = readCachedProblemTitles();
    const isFresh =
      !forceRefresh &&
      cached != null &&
      cached.savedAt > 0 &&
      nowMs - cached.savedAt <= modelsCacheTtlMs;

    if (isFresh) {
      return { ok: true, titles: cached.titles, fromCache: true };
    }

    const resp = await scheduler.fetchResource(PROBLEMS_LIST_URL, { signal });
    if (!resp?.ok || !Array.isArray(resp.data)) {
      if (cached) {
        return { ok: false, titles: cached.titles, fromCache: true };
      }
      return { ok: false, titles: {}, fromCache: false };
    }

    const titles = {};
    for (const item of resp.data) {
      if (item && typeof item.id === "string" && item.id) {
        const title =
          typeof item.title === "string" && item.title.trim()
            ? item.title.trim()
            : typeof item.name === "string" && item.name.trim()
              ? item.name.trim()
              : "";
        if (title) {
          titles[item.id] = title;
        }
      }
    }

    persistProblemTitles(titles, nowMs);
    return { ok: true, titles, fromCache: false };
  }

  return {
    preload,
    subscribeUser,
    readCachedActivity,
    ensureRangeLoaded,
    readCachedProblemModels,
    ensureProblemModelsLoaded,
    readCachedProblemTitles,
    ensureProblemTitlesLoaded,
    readCachedSolvedProblems,
    ensureAllTimeSolvedProblemsLoaded,
    readCachedUserSubmissions,
    ensureRecentUserSubmissionsLoaded,
    loadOlderUserSubmissions,
  };
}
