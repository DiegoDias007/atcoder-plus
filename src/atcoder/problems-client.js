import { cleanupLegacyLocalStorage, createKvStore } from "../storage/kv-store.js";
import { createLruStore } from "../storage/lru.js";
import { isPendingVerdict } from "./parsers.js";

const API_BASE = "https://kenkoooo.com/atcoder/atcoder-api/v3";
const MODELS_URL = "https://kenkoooo.com/atcoder/resources/problem-models.json";
const PROBLEMS_URL = "https://kenkoooo.com/atcoder/resources/problems.json";

const USER_PREFIX = "au_user_store_v2_";
const USER_INDEX_KEY = "au_user_store_index_v2";
const MODELS_KEY = "au_problem_models_v2";
const PROBLEMS_KEY = "au_problems_list_v2";
const MIGRATED_KEY = "au_storage_migrated_v2";
const LEGACY_PREFIXES = ["au_activity_v1_", "au_solved_problems_v1_", "au_user_submissions_v1_"];
const LEGACY_KEYS = [
  "au_activity_index_v1",
  "au_solved_problems_index_v1",
  "au_user_submissions_index_v1",
  "au_problem_models_v1",
  "au_problems_list_v1",
];

export const DEFAULT_ACTIVITY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SUBMISSIONS_CACHE_TTL_MS = 10 * 60 * 1000;

const PAGE_SIZE = 500;
const CRAWL_LAG_SEC = 600;
const DAY_SEC = 86_400;
const ATCODER_LAUNCH_SEC = 1_325_376_000;
const LOOKBACK_STEPS_SEC = [30, 180, 365, 730, 1460].map((d) => d * DAY_SEC);
const RETRYABLE = new Set([0, 408, 429, 502, 503, 504]);
let nextBridgeSeq = 1;

const pad2 = (n) => (n < 10 ? `0${n}` : `${n}`);
const abortErr = () => new DOMException("Aborted", "AbortError");
const numOr = (v, fb) => (typeof v === "number" && Number.isFinite(v) ? v : fb);
const strOr = (v) => (typeof v === "string" ? v : "");

export const formatLocalDateKey = (d) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

export const epochSecondToLocalDateKey = (s) => formatLocalDateKey(new Date(s * 1000));

export function mergeRanges(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const valid = [];
  for (const r of ranges) {
    if (
      Array.isArray(r) &&
      r.length === 2 &&
      Number.isFinite(r[0]) &&
      Number.isFinite(r[1]) &&
      r[0] < r[1]
    ) {
      valid.push([Math.floor(r[0]), Math.floor(r[1])]);
    }
  }
  if (valid.length === 0) return [];
  valid.sort((a, b) => a[0] - b[0]);
  const out = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const prev = out[out.length - 1];
    if (valid[i][0] <= prev[1]) prev[1] = Math.max(prev[1], valid[i][1]);
    else out.push(valid[i]);
  }
  return out;
}

export function subtractCoveredRanges(targetStart, targetEnd, coveredRanges) {
  const start = Math.floor(targetStart);
  const end = Math.floor(targetEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) return [];
  const gaps = [];
  let cursor = start;
  for (const [cs, ce] of mergeRanges(coveredRanges)) {
    if (ce <= cursor) continue;
    if (cs >= end) break;
    if (cs > cursor) gaps.push([cursor, Math.min(cs, end)]);
    cursor = Math.max(cursor, ce);
    if (cursor >= end) break;
  }
  if (cursor < end) gaps.push([cursor, end]);
  return gaps;
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortErr());
    const onAbort = () => {
      clearTimeout(t);
      reject(abortErr());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(raw) {
  const s = Number.parseFloat(raw || "");
  return Number.isFinite(s) && s > 0 ? Math.min(10_000, Math.round(s * 1000)) : 0;
}

async function defaultFetchJson(url, { signal, ifNoneMatch } = {}) {
  if (signal?.aborted) throw abortErr();
  if (typeof chrome !== "undefined" && chrome?.runtime?.sendMessage) {
    const requestId = `req_${nextBridgeSeq++}_${Date.now()}`;
    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        try {
          chrome.runtime.sendMessage({ type: "au_abort_fetch", requestId }, () => {
            void chrome.runtime.lastError;
          });
        } catch {}
        reject(abortErr());
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      try {
        chrome.runtime.sendMessage(
          { type: "au_fetch_json", url, requestId, ifNoneMatch },
          (resp) => {
            signal?.removeEventListener?.("abort", onAbort);
            if (settled) return;
            settled = true;
            if (chrome.runtime.lastError || !resp)
              return resolve({ ok: false, status: 0, retryAfter: null, data: null });
            if (resp.aborted) return reject(abortErr());
            resolve(resp);
          }
        );
      } catch {
        signal?.removeEventListener?.("abort", onAbort);
        if (!settled) {
          settled = true;
          resolve({ ok: false, status: 0, retryAfter: null, data: null });
        }
      }
    });
  }
  try {
    const headers = { Accept: "application/json" };
    if (ifNoneMatch) headers["If-None-Match"] = ifNoneMatch;
    const resp = await fetch(url, { method: "GET", headers, signal });
    const retryAfter = resp.headers?.get?.("Retry-After") || null;
    const etag = resp.headers?.get?.("ETag") || ifNoneMatch || null;
    if (resp.status === 304)
      return { ok: true, status: 304, notModified: true, etag, retryAfter, data: null };
    if (!resp.ok) return { ok: false, status: resp.status, retryAfter, etag: null, data: null };
    return { ok: true, status: resp.status, etag, retryAfter, data: await resp.json() };
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    return { ok: false, status: 0, retryAfter: null, data: null };
  }
}

function normalizeSubmission(raw, tables) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const epoch = numOr(raw[1], null);
    if (epoch == null) return null;
    const problemId =
      typeof raw[2] === "number" && tables?.problems
        ? tables.problems[raw[2]] || ""
        : strOr(raw[2]);
    let contestId = strOr(raw[3]);
    if (raw[3] === 0) {
      const idx = problemId.indexOf("_");
      contestId = idx > 0 ? problemId.slice(0, idx) : "";
    }
    return {
      id: numOr(raw[0], null),
      epoch_second: epoch,
      problem_id: problemId,
      contest_id: contestId,
      language:
        typeof raw[4] === "number" && tables?.langs ? tables.langs[raw[4]] || "" : strOr(raw[4]),
      point: numOr(raw[5], 0),
      length: numOr(raw[6], 0),
      result:
        typeof raw[7] === "number" && tables?.results
          ? tables.results[raw[7]] || ""
          : strOr(raw[7]),
      execution_time: numOr(raw[8], null),
    };
  }
  if (typeof raw !== "object") return null;
  const epoch = numOr(raw.epoch_second, null);
  if (epoch == null) return null;
  return {
    id: numOr(raw.id, null),
    epoch_second: epoch,
    problem_id: strOr(raw.problem_id),
    contest_id: strOr(raw.contest_id),
    language: strOr(raw.language),
    point: numOr(raw.point, 0),
    length: numOr(raw.length, 0),
    result: strOr(raw.result),
    execution_time: numOr(raw.execution_time, null),
  };
}

const subKey = (s) =>
  s.id != null ? s.id : `ep:${s.epoch_second}|${s.problem_id}|${s.result}|${s.point}`;

function serializeUserStore(store) {
  const problems = [];
  const pMap = new Map();
  const langs = [];
  const lMap = new Map();
  const results = [];
  const rMap = new Map();
  const intern = (v, arr, map) => {
    let idx = map.get(v);
    if (idx === undefined) {
      idx = arr.length;
      arr.push(v);
      map.set(v, idx);
    }
    return idx;
  };

  const submissions = [];
  for (const s of store.submissionsById.values()) {
    const contest = s.contest_id && s.problem_id.startsWith(`${s.contest_id}_`) ? 0 : s.contest_id;
    submissions.push([
      s.id,
      s.epoch_second,
      intern(s.problem_id, problems, pMap),
      contest,
      intern(s.language, langs, lMap),
      s.point,
      s.length,
      intern(s.result, results, rMap),
      s.execution_time,
    ]);
  }
  return {
    username: store.username,
    savedAt: store.savedAt,
    allTimeSolved: store.allTimeSolved,
    allTimeSolvedSavedAt: store.allTimeSolvedSavedAt,
    coveredRanges: mergeRanges(store.coveredRanges),
    lastEpochSecond: store.lastEpochSecond,
    allTimeComplete: store.allTimeComplete,
    problems,
    langs,
    results,
    submissions,
  };
}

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
  const inFlight = new Map();
  let running = false;
  let nextSlotAtMs = 0;
  let seq = 0;

  async function fetchWithRetry(url, opts) {
    let last = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (opts?.signal?.aborted) throw abortErr();
      let res;
      try {
        res = await fetchJsonImpl(url, opts);
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        res = { ok: false, status: 0, retryAfter: null, data: null };
      }
      last = res;
      if (res?.ok || !RETRYABLE.has(res?.status ?? 0) || attempt >= maxRetries) return res;
      const delay = Math.max(
        parseRetryAfterMs(res?.retryAfter),
        Math.round(baseBackoffMs * 2 ** attempt * (0.85 + 0.3 * randomImpl()))
      );
      await sleepImpl(delay, opts?.signal);
    }
    return last;
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
        const item = queue.shift();
        if (item.controller.signal.aborted) continue;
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
        if (item.controller.signal.aborted) continue;
        try {
          const resp = await fetchWithRetry(item.url, { signal: item.controller.signal });
          nextSlotAtMs = nowImpl() + pageDelayMs;
          item.resolve(resp);
        } catch (err) {
          item.reject(err);
        }
      }
    } finally {
      running = false;
      if (queue.length > 0) pump();
    }
  }

  function joinFlight(key, entry, signal, queued) {
    entry.subscribers += 1;
    return new Promise((resolve, reject) => {
      let done = false;
      const onAbort = () => {
        if (done) return;
        done = true;
        if (--entry.subscribers <= 0 && inFlight.get(key) === entry) {
          inFlight.delete(key);
          if (queued) {
            const idx = queue.indexOf(entry);
            if (idx !== -1) queue.splice(idx, 1);
          }
          entry.controller.abort();
        }
        reject(abortErr());
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      entry.promise.then(
        (res) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (!done) {
            done = true;
            resolve(res);
          }
        },
        (err) => {
          signal?.removeEventListener?.("abort", onAbort);
          if (!done) {
            done = true;
            reject(err);
          }
        }
      );
    });
  }

  function scheduleApi(url, { priority = 1, signal } = {}) {
    if (signal?.aborted) return Promise.reject(abortErr());
    let entry = inFlight.get(url);
    if (!entry) {
      const controller = new AbortController();
      let resolveEntry;
      let rejectEntry;
      const promise = new Promise((res, rej) => {
        resolveEntry = res;
        rejectEntry = rej;
      });
      promise.catch(() => {});
      entry = {
        url,
        priority,
        seq: seq++,
        controller,
        subscribers: 0,
        promise,
        resolve: (v) => {
          inFlight.delete(url);
          resolveEntry(v);
        },
        reject: (e) => {
          inFlight.delete(url);
          rejectEntry(e);
        },
      };
      inFlight.set(url, entry);
      queue.push(entry);
      pump();
    } else if (priority < entry.priority) {
      entry.priority = priority;
    }
    return joinFlight(url, entry, signal, true);
  }

  function fetchResource(url, { signal, ifNoneMatch } = {}) {
    if (signal?.aborted) return Promise.reject(abortErr());
    const key = `${url}|${ifNoneMatch || ""}`;
    let entry = inFlight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const promise = fetchWithRetry(url, { signal: controller.signal, ifNoneMatch }).finally(
        () => {
          if (inFlight.get(key)?.promise === promise) inFlight.delete(key);
        }
      );
      promise.catch(() => {});
      entry = { controller, subscribers: 0, promise };
      inFlight.set(key, entry);
    }
    return joinFlight(key, entry, signal, false);
  }

  return { scheduleApi, fetchResource };
}

function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortErr());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortErr());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

function extractDifficulties(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [id, val] of Object.entries(raw)) {
    const d = typeof val === "number" ? val : val?.difficulty;
    if (typeof d === "number" && Number.isFinite(d)) out[id] = d;
  }
  return out;
}

function extractTitles(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!Array.isArray(raw)) return raw;
  const out = {};
  for (const item of raw) {
    if (!item || typeof item.id !== "string" || !item.id) continue;
    const title = strOr(item.title).trim() || strOr(item.name).trim();
    if (title) out[item.id] = title;
  }
  return out;
}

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
  maxCachedUsers = 20,
  pageDelayMs = 1050,
  maxRetries = 2,
  baseBackoffMs = 1000,
  maxPagesPerGap = 30,
  maxAllTimePages = 200,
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

  const userCache = new Map();
  const activeTasksByUser = new Map();
  const userListeners = new Map();
  const resourceCache = new Map();
  const pendingAsyncSaves = new Set();
  let asyncFlushScheduled = false;
  let persistChain = Promise.resolve();

  const keyForUser = (lower) => `${USER_PREFIX}${lower}`;
  const userLru = createLruStore({
    kvStore,
    indexKey: USER_INDEX_KEY,
    keyForId: keyForUser,
    maxEntries: maxCachedUsers,
    onEvict: (lower) => userCache.delete(lower),
  });

  const createEmptyStore = (username) => ({
    username,
    savedAt: 0,
    allTimeSolved: null,
    allTimeSolvedSavedAt: 0,
    coveredRanges: [],
    lastEpochSecond: 0,
    allTimeComplete: false,
    submissionsById: new Map(),
    dailySets: new Map(),
    solvedSet: new Set(),
    pendingKeys: new Set(),
    acIndexDirty: false,
    sortedSubmissions: null,
    activityCache: null,
    solvedCache: null,
    dirty: false,
  });

  function addAcToIndexes(store, sub) {
    if (sub.result !== "AC" || !sub.problem_id) return;
    store.solvedSet.add(sub.problem_id);
    const day = toDateKey(sub.epoch_second);
    let set = store.dailySets.get(day);
    if (!set) {
      set = new Set();
      store.dailySets.set(day, set);
    }
    set.add(sub.problem_id);
  }

  function ensureAcIndexes(store) {
    if (!store.acIndexDirty) return;
    store.dailySets.clear();
    store.solvedSet.clear();
    for (const sub of store.submissionsById.values()) addAcToIndexes(store, sub);
    store.acIndexDirty = false;
  }

  function hydrateStore(username, raw) {
    if (!raw || typeof raw !== "object") return null;
    const store = createEmptyStore(typeof raw.username === "string" ? raw.username : username);
    store.savedAt = numOr(raw.savedAt, 0);
    store.allTimeSolved = numOr(raw.allTimeSolved, null);
    store.allTimeSolvedSavedAt = numOr(raw.allTimeSolvedSavedAt, store.savedAt);
    store.coveredRanges = mergeRanges(raw.coveredRanges);
    store.lastEpochSecond = numOr(raw.lastEpochSecond, 0);
    store.allTimeComplete = Boolean(raw.allTimeComplete);
    const tables = {
      problems: Array.isArray(raw.problems) ? raw.problems : null,
      langs: Array.isArray(raw.langs) ? raw.langs : null,
      results: Array.isArray(raw.results) ? raw.results : null,
    };
    if (Array.isArray(raw.submissions)) {
      for (const item of raw.submissions) {
        const sub = normalizeSubmission(item, tables);
        if (!sub) continue;
        const key = subKey(sub);
        store.submissionsById.set(key, sub);
        if (isPendingVerdict(sub.result)) store.pendingKeys.add(key);
        addAcToIndexes(store, sub);
        if (sub.epoch_second > store.lastEpochSecond) store.lastEpochSecond = sub.epoch_second;
      }
    }
    return store;
  }

  function upsertBatch(store, batch) {
    let changed = false;
    let acChanged = false;
    for (const rawSub of batch) {
      const sub = normalizeSubmission(rawSub, null);
      if (!sub) continue;
      const key = subKey(sub);
      const prev = store.submissionsById.get(key);
      if (
        !prev ||
        prev.result !== sub.result ||
        prev.point !== sub.point ||
        prev.execution_time !== sub.execution_time
      ) {
        store.submissionsById.set(key, sub);
        changed = true;
        if (isPendingVerdict(sub.result)) store.pendingKeys.add(key);
        else store.pendingKeys.delete(key);
        if (prev?.result === "AC" && sub.result !== "AC") {
          store.acIndexDirty = true;
          acChanged = true;
        } else if (sub.result === "AC" && sub.problem_id) {
          addAcToIndexes(store, sub);
          acChanged = true;
        }
      }
      if (sub.epoch_second > store.lastEpochSecond) store.lastEpochSecond = sub.epoch_second;
    }
    if (changed) {
      store.sortedSubmissions = null;
      store.dirty = true;
    }
    if (acChanged) {
      store.activityCache = null;
      store.solvedCache = null;
    }
    return changed;
  }

  const invalidateDerived = (store) => {
    store.activityCache = null;
    store.solvedCache = null;
  };

  function emitUserUpdate(username, store) {
    const listeners = userListeners.get(username.toLowerCase());
    if (!listeners) return;
    for (const fn of listeners) {
      try {
        fn(store);
      } catch {}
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

  function getUserStore(username, create = false) {
    const lower = username.toLowerCase();
    let store = userCache.get(lower);
    if (store) return store;
    if (!kvStore.isAsync) {
      store = hydrateStore(username, kvStore.getSync(keyForUser(lower)));
      if (store) {
        userCache.set(lower, store);
        return store;
      }
    }
    if (!create) return null;
    store = createEmptyStore(username);
    userCache.set(lower, store);
    return store;
  }

  function flushAsyncSaves() {
    asyncFlushScheduled = false;
    const keys = Array.from(pendingAsyncSaves);
    pendingAsyncSaves.clear();
    for (const lower of keys) {
      const store = userCache.get(lower);
      if (!store || !store.dirty) continue;
      store.dirty = false;
      const serialized = serializeUserStore(store);
      persistChain = persistChain.then(() => userLru.writeAsync(lower, serialized));
    }
  }

  function persistUserStore(username, store) {
    const lower = username.toLowerCase();
    userCache.set(lower, store);
    if (!kvStore.isAsync) {
      store.dirty = false;
      userLru.writeSync(lower, serializeUserStore(store));
      return;
    }
    store.dirty = true;
    pendingAsyncSaves.add(lower);
    if (!asyncFlushScheduled) {
      asyncFlushScheduled = true;
      queueMicrotask(flushAsyncSaves);
    }
  }

  async function preload(username, { includeModels = true, includeTitles = true } = {}) {
    if (!kvStore.isAsync) return;
    const lower = typeof username === "string" ? username.toLowerCase() : "";
    const keys = [USER_INDEX_KEY, MIGRATED_KEY];
    if (lower) keys.push(keyForUser(lower));
    if (includeModels) keys.push(MODELS_KEY);
    if (includeTitles) keys.push(PROBLEMS_KEY);

    const items = await kvStore.getMany(keys);
    userLru.hydrateIndex(items[USER_INDEX_KEY]);

    if (lower && !userCache.has(lower) && items[keyForUser(lower)]) {
      const hydrated = hydrateStore(username, items[keyForUser(lower)]);
      if (hydrated) userCache.set(lower, hydrated);
    }
    for (const [enabled, key, field] of [
      [includeModels, MODELS_KEY, "difficulties"],
      [includeTitles, PROBLEMS_KEY, "titles"],
    ]) {
      const p = enabled && !resourceCache.has(key) ? items[key] : null;
      if (p?.[field]) {
        resourceCache.set(key, {
          savedAt: numOr(p.savedAt, 0),
          etag: strOr(p.etag) || null,
          data: p[field],
        });
      }
    }
    if (!items[MIGRATED_KEY]) {
      cleanupLegacyLocalStorage(LEGACY_PREFIXES, LEGACY_KEYS);
      await kvStore.set(MIGRATED_KEY, true);
    }
  }

  const getRecentThreshold = (store) =>
    Math.max(
      0,
      (store.savedAt > 0 ? Math.floor(store.savedAt / 1000) : Math.floor(nowImpl() / 1000)) -
        CRAWL_LAG_SEC -
        60
    );

  function getEffectiveCoverage(store, nowMs, ttlMs, bypassTtl) {
    if (bypassTtl || store.savedAt <= 0 || nowMs - store.savedAt > ttlMs)
      return store.coveredRanges;
    const savedAtSec = Math.floor(store.savedAt / 1000);
    if (
      !store.coveredRanges.some(([, end]) => end >= Math.max(0, savedAtSec - CRAWL_LAG_SEC - 60))
    ) {
      return store.coveredRanges;
    }
    return mergeRanges([
      ...store.coveredRanges,
      [Math.max(0, savedAtSec - CRAWL_LAG_SEC - 1), Math.floor(nowMs / 1000) + 1],
    ]);
  }

  function computeOldestLoadedSecond(store) {
    if (store.allTimeComplete) return 0;
    const last = store.coveredRanges[store.coveredRanges.length - 1];
    return last && last[1] >= getRecentThreshold(store) ? last[0] : null;
  }

  function updateAllTimeComplete(store) {
    const first = store.coveredRanges[0];
    if (first && first[0] === 0 && first[1] >= getRecentThreshold(store))
      store.allTimeComplete = true;
  }

  function computeHeadRefreshStart(store) {
    let earliestPending = null;
    for (const key of store.pendingKeys) {
      const sub = store.submissionsById.get(key);
      if (sub && (earliestPending == null || sub.epoch_second < earliestPending))
        earliestPending = sub.epoch_second;
    }
    const base =
      store.lastEpochSecond > 0
        ? store.lastEpochSecond
        : store.savedAt > 0
          ? Math.floor(store.savedAt / 1000)
          : 0;
    const tailStart = base > 0 ? Math.max(0, base - CRAWL_LAG_SEC) : 0;
    return earliestPending != null ? Math.min(tailStart, earliestPending) : tailStart;
  }

  function buildActivityRecord(store) {
    if (!store) return null;
    ensureAcIndexes(store);
    if (!store.activityCache) {
      const dailyProblems = {};
      for (const [day, set] of store.dailySets.entries()) dailyProblems[day] = Array.from(set);
      store.activityCache = {
        username: store.username,
        savedAt: store.savedAt,
        allTimeSolved: store.allTimeSolved ?? (store.allTimeComplete ? store.solvedSet.size : null),
        coveredRanges: store.coveredRanges.map((r) => [...r]),
        dailyProblems,
      };
    }
    return store.activityCache;
  }

  function buildSolvedProblemsRecord(store) {
    if (!store) return null;
    ensureAcIndexes(store);
    if (!store.solvedCache) {
      store.solvedCache = {
        username: store.username,
        savedAt: store.savedAt,
        lastEpochSecond: store.lastEpochSecond,
        complete: store.allTimeComplete,
        problemIds: Array.from(store.solvedSet),
      };
    }
    return store.solvedCache;
  }

  function buildUserSubmissionsRecord(store) {
    if (!store) return null;
    if (!store.sortedSubmissions) {
      store.sortedSubmissions = Array.from(store.submissionsById.values()).sort(
        (a, b) => b.epoch_second - a.epoch_second || (b.id || 0) - (a.id || 0)
      );
    }
    return {
      username: store.username,
      savedAt: store.savedAt,
      lastEpochSecond: store.lastEpochSecond,
      oldestLoadedSecond: computeOldestLoadedSecond(store),
      complete: store.allTimeComplete,
      submissions: store.sortedSubmissions,
    };
  }

  async function paginateInterval(
    username,
    store,
    gapStart,
    gapEnd,
    { priority = 1, maxPages = maxPagesPerGap, signal, onProgress } = {}
  ) {
    let cursor = Math.max(0, Math.floor(gapStart));
    let pages = 0;
    let fetchedRequests = 0;
    let hadError = false;
    let completed = false;
    let dirtyInLoop = false;

    try {
      while (cursor < gapEnd && pages < maxPages) {
        if (signal?.aborted) throw abortErr();
        fetchedRequests += 1;
        pages += 1;
        const resp = await scheduler.scheduleApi(
          `${API_BASE}/user/submissions?user=${encodeURIComponent(username)}&from_second=${cursor}`,
          { priority, signal }
        );
        if (!resp?.ok || !Array.isArray(resp.data)) {
          hadError = true;
          break;
        }
        const safeEnd = Math.max(0, Math.floor(nowImpl() / 1000) - CRAWL_LAG_SEC);
        const batch = resp.data;
        if (batch.length > 0 && upsertBatch(store, batch)) dirtyInLoop = true;
        const last = batch[batch.length - 1];
        const lastEpoch = last ? numOr(last.epoch_second ?? last[1], null) : null;

        if (batch.length < PAGE_SIZE || lastEpoch == null || lastEpoch >= gapEnd) {
          completed = true;
          const coveredEnd =
            batch.length < PAGE_SIZE || lastEpoch == null ? safeEnd : Math.min(gapEnd, safeEnd);
          if (coveredEnd > gapStart)
            store.coveredRanges = mergeRanges([...store.coveredRanges, [gapStart, coveredEnd]]);
          updateAllTimeComplete(store);
          invalidateDerived(store);
          dirtyInLoop = true;
          onProgress?.(store);
          break;
        }

        const partialEnd = Math.min(lastEpoch, safeEnd);
        if (partialEnd > gapStart) {
          store.coveredRanges = mergeRanges([...store.coveredRanges, [gapStart, partialEnd]]);
          invalidateDerived(store);
          dirtyInLoop = true;
        }
        onProgress?.(store);
        cursor = lastEpoch > cursor ? lastEpoch : lastEpoch + 1;
      }
    } catch (err) {
      if (dirtyInLoop) persistUserStore(username, store);
      throw err;
    }

    const hitPageCap = !hadError && !completed && pages >= maxPages;
    if (dirtyInLoop && (hadError || hitPageCap)) persistUserStore(username, store);
    return { ok: !hadError && completed, hadError, hitPageCap, fetchedRequests };
  }

  async function syncIntervals(username, store, gaps, opts = {}) {
    const lower = username.toLowerCase();
    let activeTasks = activeTasksByUser.get(lower);
    if (!activeTasks) {
      activeTasks = [];
      activeTasksByUser.set(lower, activeTasks);
    }
    let fetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;
    const myTasks = [];
    const siblings = [];

    for (const [rawStart, rawEnd] of gaps) {
      const unclaimed = subtractCoveredRanges(
        rawStart,
        rawEnd,
        activeTasks.map((t) => [t.start, t.end])
      );
      for (const t of activeTasks) {
        if (t.end > rawStart && t.start < rawEnd && !siblings.includes(t)) siblings.push(t);
      }
      for (const [subStart, subEnd] of unclaimed) {
        const task = { start: subStart, end: subEnd, promise: null };
        task.promise = paginateInterval(username, store, subStart, subEnd, opts).finally(() => {
          const idx = activeTasks.indexOf(task);
          if (idx !== -1) activeTasks.splice(idx, 1);
        });
        activeTasks.push(task);
        myTasks.push(task);
      }
    }

    const absorb = (r) => {
      fetchedRequests += r.fetchedRequests;
      if (r.hadError) hadError = true;
      if (r.hitPageCap) hitPageCap = true;
    };
    for (const task of myTasks) absorb(await task.promise);

    if (siblings.length > 0) {
      await Promise.all(
        siblings.map((t) =>
          waitWithSignal(
            t.promise.catch(() => null),
            opts.signal
          )
        )
      );
      if (!opts.signal?.aborted && !hadError) {
        const safeEnd = Math.max(0, Math.floor(nowImpl() / 1000) - CRAWL_LAG_SEC);
        for (const [rawStart, rawEnd] of gaps) {
          const clamped = Math.min(rawEnd, safeEnd);
          if (clamped <= rawStart) continue;
          for (const [ls, le] of subtractCoveredRanges(rawStart, clamped, store.coveredRanges)) {
            absorb(await paginateInterval(username, store, ls, le, opts));
          }
        }
      }
    }
    return { ok: !hadError && !hitPageCap, hadError, hitPageCap, fetchedRequests };
  }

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
    const safeEnd = Math.max(0, Math.floor(nowMs / 1000) - CRAWL_LAG_SEC);
    const targetStart = Math.max(0, Math.floor(startSec));
    const targetEnd = Math.max(targetStart, Math.floor(endSec));
    const store = getUserStore(username, true);

    const isAllTimeFresh =
      !forceRefresh &&
      store.allTimeSolved != null &&
      store.allTimeSolvedSavedAt > 0 &&
      nowMs - store.allTimeSolvedSavedAt <= cacheTtlMs;

    const gaps = forceRefresh
      ? targetEnd >= safeEnd && store.coveredRanges.length > 0
        ? mergeRanges([
            ...subtractCoveredRanges(targetStart, targetEnd, store.coveredRanges),
            [Math.max(targetStart, computeHeadRefreshStart(store)), targetEnd],
          ])
        : [[targetStart, targetEnd]]
      : subtractCoveredRanges(
          targetStart,
          targetEnd,
          getEffectiveCoverage(store, nowMs, cacheTtlMs, false)
        );

    const needsAllTime = includeAllTime && !isAllTimeFresh && !store.allTimeComplete;
    if (gaps.length === 0 && !needsAllTime) {
      return { ok: true, record: buildActivityRecord(store), fetchedRequests: 0, fromCache: true };
    }

    onFetchStart?.();
    let fetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;

    const allTimePromise = needsAllTime
      ? (async () => {
          fetchedRequests += 1;
          const res = await scheduler.scheduleApi(
            `${API_BASE}/user/ac_rank?user=${encodeURIComponent(username)}`,
            {
              priority: 0,
              signal,
            }
          );
          if (res?.ok && typeof res.data?.count === "number") {
            store.allTimeSolved = res.data.count;
            store.allTimeSolvedSavedAt = nowImpl();
            invalidateDerived(store);
            onProgress?.(buildActivityRecord(store));
          } else if (res?.status === 404) {
            store.allTimeSolved = 0;
            store.allTimeSolvedSavedAt = nowImpl();
            invalidateDerived(store);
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
            onProgress: (s) => onProgress?.(buildActivityRecord(s)),
          }).then((r) => {
            fetchedRequests += r.fetchedRequests;
            if (r.hadError) hadError = true;
            if (r.hitPageCap) hitPageCap = true;
          })
        : Promise.resolve();

    await Promise.all([allTimePromise, rangePromise]);

    if (!hadError && !hitPageCap) {
      if (targetEnd >= safeEnd || needsAllTime) store.savedAt = nowImpl();
      updateAllTimeComplete(store);
      if (store.allTimeComplete) {
        ensureAcIndexes(store);
        store.allTimeSolved = store.solvedSet.size;
        store.allTimeSolvedSavedAt = nowImpl();
      }
      invalidateDerived(store);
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

  async function ensureAllTimeSolvedProblemsLoaded(
    username,
    { forceRefresh = false, signal, onFetchStart, onProgress } = {}
  ) {
    const nowMs = nowImpl();
    const store = getUserStore(username, true);
    if (
      !forceRefresh &&
      store.allTimeComplete &&
      store.savedAt > 0 &&
      nowMs - store.savedAt <= cacheTtlMs
    ) {
      return {
        ok: true,
        record: buildSolvedProblemsRecord(store),
        fetchedRequests: 0,
        fromCache: true,
      };
    }
    onFetchStart?.();
    const targetEnd = Math.floor(nowMs / 1000) + 1;
    let gaps = store.allTimeComplete
      ? [[computeHeadRefreshStart(store), targetEnd]]
      : subtractCoveredRanges(
          0,
          targetEnd,
          getEffectiveCoverage(store, nowMs, cacheTtlMs, forceRefresh)
        );
    if (!store.allTimeComplete && forceRefresh && store.coveredRanges.length > 0) {
      gaps = mergeRanges([...gaps, [computeHeadRefreshStart(store), targetEnd]]);
    }

    const res = await syncIntervals(username, store, gaps, {
      priority: 2,
      maxPages: maxAllTimePages,
      signal,
      onProgress: (s) => onProgress?.(buildSolvedProblemsRecord(s)),
    });
    if (res.ok) {
      store.savedAt = nowImpl();
      store.allTimeComplete = true;
      ensureAcIndexes(store);
      store.allTimeSolved = store.solvedSet.size;
      store.allTimeSolvedSavedAt = store.savedAt;
      invalidateDerived(store);
    }
    persistUserStore(username, store);
    emitUserUpdate(username, store);
    return {
      ok: res.ok,
      record: buildSolvedProblemsRecord(store),
      fetchedRequests: res.fetchedRequests,
      fromCache: false,
    };
  }

  function nextOlderStart(currentOldestSec, nowSec) {
    if (currentOldestSec === 0) return 0;
    if (currentOldestSec == null) return Math.max(0, nowSec - LOOKBACK_STEPS_SEC[0]);
    const elapsed = Math.max(0, nowSec - currentOldestSec);
    for (const step of LOOKBACK_STEPS_SEC) {
      if (step > elapsed + DAY_SEC) return Math.max(0, nowSec - step);
    }
    const nextChunk = currentOldestSec - 730 * DAY_SEC;
    return nextChunk <= ATCODER_LAUNCH_SEC ? 0 : nextChunk;
  }

  async function stepBackwardWindows(username, store, nowSec, targetSize, { signal, onProgress }) {
    let fetchedRequests = 0;
    let hadError = false;
    let hitPageCap = false;
    while (!hadError && !hitPageCap && store.submissionsById.size < targetSize) {
      const prevOldest = computeOldestLoadedSecond(store);
      if (prevOldest === 0) break;
      const nextStart = nextOlderStart(prevOldest, nowSec);
      const gaps = subtractCoveredRanges(nextStart, prevOldest ?? nowSec + 1, store.coveredRanges);
      if (gaps.length === 0) {
        if (nextStart === 0) {
          store.allTimeComplete = true;
          updateAllTimeComplete(store);
        }
        break;
      }
      const res = await syncIntervals(username, store, gaps, {
        priority: 0,
        maxPages: maxPagesPerGap,
        signal,
        onProgress: (s) => onProgress?.(buildUserSubmissionsRecord(s)),
      });
      fetchedRequests += res.fetchedRequests;
      if (res.hadError) hadError = true;
      if (res.hitPageCap) hitPageCap = true;
      if (res.ok && nextStart === 0) store.allTimeComplete = true;
    }
    return { fetchedRequests, hadError, hitPageCap };
  }

  async function ensureRecentUserSubmissionsLoaded(
    username,
    { minCount = 25, forceRefresh = false, signal, onFetchStart, onProgress } = {}
  ) {
    const nowMs = nowImpl();
    const nowSec = Math.floor(nowMs / 1000);
    const store = getUserStore(username, true);
    const currentOldest = computeOldestLoadedSecond(store);
    if (
      !forceRefresh &&
      (store.submissionsById.size >= minCount || currentOldest === 0) &&
      store.savedAt > 0 &&
      nowMs - store.savedAt <= submissionsCacheTtlMs
    ) {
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
    if (currentOldest != null) {
      const head = await syncIntervals(
        username,
        store,
        [[computeHeadRefreshStart(store), nowSec + 1]],
        {
          priority: 0,
          maxPages: maxPagesPerGap,
          signal,
          onProgress: (s) => onProgress?.(buildUserSubmissionsRecord(s)),
        }
      );
      fetchedRequests += head.fetchedRequests;
      hadError = head.hadError;
      hitPageCap = head.hitPageCap;
    }
    if (!hadError && !hitPageCap) {
      const step = await stepBackwardWindows(username, store, nowSec, minCount, {
        signal,
        onProgress,
      });
      fetchedRequests += step.fetchedRequests;
      hadError = step.hadError;
      hitPageCap = step.hitPageCap;
    }
    if (!hadError && !hitPageCap) {
      store.savedAt = nowImpl();
      updateAllTimeComplete(store);
      invalidateDerived(store);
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

  async function loadOlderUserSubmissions(
    username,
    { targetAdditional = 25, signal, onFetchStart, onProgress } = {}
  ) {
    const store = getUserStore(username, true);
    if (computeOldestLoadedSecond(store) === 0) {
      return {
        ok: true,
        record: buildUserSubmissionsRecord(store),
        fetchedRequests: 0,
        fromCache: true,
      };
    }
    onFetchStart?.();
    const res = await stepBackwardWindows(
      username,
      store,
      Math.floor(nowImpl() / 1000),
      store.submissionsById.size + targetAdditional,
      { signal, onProgress }
    );
    updateAllTimeComplete(store);
    invalidateDerived(store);
    persistUserStore(username, store);
    emitUserUpdate(username, store);
    return {
      ok: !res.hadError && !res.hitPageCap,
      record: buildUserSubmissionsRecord(store),
      fetchedRequests: res.fetchedRequests,
      fromCache: false,
    };
  }

  function readCachedResource(cacheKey, fieldName) {
    let cached = resourceCache.get(cacheKey);
    if (!cached && !kvStore.isAsync) {
      const parsed = kvStore.getSync(cacheKey);
      if (parsed && typeof parsed === "object" && parsed[fieldName]) {
        cached = {
          savedAt: numOr(parsed.savedAt, 0),
          etag: strOr(parsed.etag) || null,
          data: parsed[fieldName],
        };
        resourceCache.set(cacheKey, cached);
      }
    }
    return cached ? { savedAt: cached.savedAt, etag: cached.etag, [fieldName]: cached.data } : null;
  }

  function saveResource(cacheKey, fieldName, entry) {
    resourceCache.set(cacheKey, {
      savedAt: entry.savedAt,
      etag: entry.etag,
      data: entry[fieldName],
    });
    if (!kvStore.isAsync) kvStore.setSync(cacheKey, entry);
    else persistChain = persistChain.then(() => kvStore.set(cacheKey, entry));
  }

  async function ensureResourceLoaded(
    cacheKey,
    url,
    fieldName,
    transform,
    { forceRefresh = false, signal } = {}
  ) {
    const nowMs = nowImpl();
    const cached = readCachedResource(cacheKey, fieldName);
    if (
      !forceRefresh &&
      cached &&
      cached.savedAt > 0 &&
      nowMs - cached.savedAt <= modelsCacheTtlMs
    ) {
      return { ok: true, [fieldName]: cached[fieldName], fromCache: true };
    }
    const resp = await scheduler.fetchResource(url, {
      signal,
      ifNoneMatch: cached?.etag || undefined,
    });
    if (resp?.ok && (resp.status === 304 || resp.notModified) && cached) {
      saveResource(cacheKey, fieldName, {
        savedAt: nowMs,
        etag: resp.etag || cached.etag,
        [fieldName]: cached[fieldName],
      });
      return { ok: true, [fieldName]: cached[fieldName], fromCache: true };
    }
    const transformed = resp?.ok ? transform(resp.data) : null;
    if (!transformed)
      return {
        ok: false,
        [fieldName]: cached ? cached[fieldName] : {},
        fromCache: Boolean(cached),
      };
    saveResource(cacheKey, fieldName, {
      savedAt: nowMs,
      etag: resp.etag || null,
      [fieldName]: transformed,
    });
    return { ok: true, [fieldName]: transformed, fromCache: false };
  }

  return {
    preload,
    subscribeUser,
    readCachedActivity: (u) => (u ? buildActivityRecord(getUserStore(u)) : null),
    ensureRangeLoaded,
    readCachedProblemModels: () => readCachedResource(MODELS_KEY, "difficulties"),
    ensureProblemModelsLoaded: (opts) =>
      ensureResourceLoaded(MODELS_KEY, MODELS_URL, "difficulties", extractDifficulties, opts),
    readCachedProblemTitles: () => readCachedResource(PROBLEMS_KEY, "titles"),
    ensureProblemTitlesLoaded: (opts) =>
      ensureResourceLoaded(PROBLEMS_KEY, PROBLEMS_URL, "titles", extractTitles, opts),
    readCachedSolvedProblems: (u) => (u ? buildSolvedProblemsRecord(getUserStore(u)) : null),
    ensureAllTimeSolvedProblemsLoaded,
    readCachedUserSubmissions: (u) => (u ? buildUserSubmissionsRecord(getUserStore(u)) : null),
    ensureRecentUserSubmissionsLoaded,
    loadOlderUserSubmissions,
  };
}
