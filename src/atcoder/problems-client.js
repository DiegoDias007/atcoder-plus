const API_BASE = "https://kenkoooo.com/atcoder/atcoder-api/v3";
const ACTIVITY_CACHE_PREFIX = "au_activity_v1_";
const ACTIVITY_CACHE_INDEX_KEY = "au_activity_index_v1";

export const DEFAULT_ACTIVITY_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MAX_CACHED_USERS = 40;
const DEFAULT_PAGE_DELAY_MS = 500;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_BACKOFF_MS = 800;
const MAX_RETRY_AFTER_MS = 5000;
const MAX_PAGES_PER_GAP = 30;
const SUBMISSIONS_PAGE_SIZE = 500;
const CRAWL_LAG_BUFFER_SEC = 10 * 60;

function pad2(n) {
  return String(n).padStart(2, "0");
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
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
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
    throw new DOMException("Aborted", "AbortError");
  }

  if (typeof chrome !== "undefined" && chrome?.runtime?.sendMessage) {
    const response = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "au_fetch_json", url }, (resp) => {
          if (chrome.runtime.lastError || !resp) {
            resolve(null);
            return;
          }
          resolve(resp);
        });
      } catch (_) {
        resolve(null);
      }
    });
    if (response) {
      return response;
    }
  }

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
}

function createEmptyUserRecord(username, tzOffsetMinutes) {
  return {
    username,
    savedAt: 0,
    tzOffsetMinutes,
    allTimeSolved: null,
    coveredRanges: [],
    dailyProblems: {},
  };
}

function cloneDailyProblems(dailyProblems) {
  const copy = {};
  for (const [day, list] of Object.entries(dailyProblems || {})) {
    if (Array.isArray(list) && list.length > 0) {
      copy[day] = [...list];
    }
  }
  return copy;
}

/**
 * Client for AtCoder Problems API v3 (`kenkoooo.com`) with 12-hour SWR caching,
 * interval-based on-demand year fetching, and polite sequential pagination.
 */
export function createProblemsClient({
  fetchJsonImpl = defaultFetchJson,
  localStorageImpl = typeof localStorage !== "undefined" ? localStorage : null,
  nowImpl = () => Date.now(),
  sleepImpl = defaultSleep,
  toDateKey = epochSecondToLocalDateKey,
  getTimezoneOffset = () => new Date().getTimezoneOffset(),
  cacheTtlMs = DEFAULT_ACTIVITY_CACHE_TTL_MS,
  maxCachedUsers = DEFAULT_MAX_CACHED_USERS,
  pageDelayMs = DEFAULT_PAGE_DELAY_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxPagesPerGap = MAX_PAGES_PER_GAP,
} = {}) {
  const memoryCache = new Map();

  function getUserKey(username) {
    return `${ACTIVITY_CACHE_PREFIX}${username.toLowerCase()}`;
  }

  function readCacheIndex() {
    if (!localStorageImpl) return [];
    try {
      const raw = localStorageImpl.getItem(ACTIVITY_CACHE_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((u) => typeof u === "string") : [];
    } catch (_) {
      return [];
    }
  }

  function writeCacheIndex(index) {
    if (!localStorageImpl) return;
    try {
      localStorageImpl.setItem(ACTIVITY_CACHE_INDEX_KEY, JSON.stringify(index));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function evictOldestUser(excludeLower) {
    if (!localStorageImpl) return false;
    const index = readCacheIndex();
    const targetIdx = index.findIndex((u) => u !== excludeLower);
    if (targetIdx === -1) return false;
    const [evicted] = index.splice(targetIdx, 1);
    memoryCache.delete(evicted);
    try {
      localStorageImpl.removeItem?.(getUserKey(evicted));
    } catch (_) {
      // Ignore storage errors
    }
    writeCacheIndex(index);
    return true;
  }

  function touchUserInLru(lower) {
    if (!localStorageImpl) return;
    const index = readCacheIndex().filter((u) => u !== lower);
    index.push(lower);
    while (index.length > maxCachedUsers) {
      const evicted = index.shift();
      memoryCache.delete(evicted);
      try {
        localStorageImpl.removeItem?.(getUserKey(evicted));
      } catch (_) {
        // Ignore storage errors
      }
    }
    writeCacheIndex(index);
  }

  function readCachedActivity(username) {
    const lower = username.toLowerCase();
    const currentTz = getTimezoneOffset();

    if (memoryCache.has(lower)) {
      const mem = memoryCache.get(lower);
      if (mem.tzOffsetMinutes === currentTz) {
        return {
          ...mem,
          coveredRanges: mem.coveredRanges.map((r) => [...r]),
          dailyProblems: cloneDailyProblems(mem.dailyProblems),
        };
      }
      memoryCache.delete(lower);
    }

    if (!localStorageImpl) return null;
    try {
      const raw = localStorageImpl.getItem(getUserKey(username));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.dailyProblems !== "object" ||
        parsed.dailyProblems === null
      ) {
        return null;
      }
      if (typeof parsed.tzOffsetMinutes === "number" && parsed.tzOffsetMinutes !== currentTz) {
        return null;
      }
      const record = {
        username: parsed.username || username,
        savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
        tzOffsetMinutes: currentTz,
        allTimeSolved:
          typeof parsed.allTimeSolved === "number" && Number.isFinite(parsed.allTimeSolved)
            ? parsed.allTimeSolved
            : null,
        coveredRanges: mergeRanges(parsed.coveredRanges),
        dailyProblems: cloneDailyProblems(parsed.dailyProblems),
      };
      memoryCache.set(lower, record);
      return {
        ...record,
        coveredRanges: record.coveredRanges.map((r) => [...r]),
        dailyProblems: cloneDailyProblems(record.dailyProblems),
      };
    } catch (_) {
      return null;
    }
  }

  function persistUserRecord(username, record) {
    const lower = username.toLowerCase();
    const normalized = {
      username: record.username || username,
      savedAt: record.savedAt || 0,
      tzOffsetMinutes: getTimezoneOffset(),
      allTimeSolved:
        typeof record.allTimeSolved === "number" && Number.isFinite(record.allTimeSolved)
          ? record.allTimeSolved
          : null,
      coveredRanges: mergeRanges(record.coveredRanges),
      dailyProblems: cloneDailyProblems(record.dailyProblems),
    };

    memoryCache.set(lower, normalized);
    if (!localStorageImpl) return normalized;

    const key = getUserKey(username);
    const payload = JSON.stringify(normalized);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        localStorageImpl.setItem(key, payload);
        touchUserInLru(lower);
        return normalized;
      } catch (_) {
        if (!evictOldestUser(lower)) {
          return normalized;
        }
      }
    }
    return normalized;
  }

  async function fetchJsonWithRetry(url, { signal } = {}) {
    let lastResult = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const result = await fetchJsonImpl(url, { signal });
      lastResult = result;
      if (result?.ok) return result;

      const status = result?.status ?? 0;
      const retryable = status === 429 || status === 502 || status === 503 || status === 504;
      if (!retryable || attempt >= maxRetries) {
        return result;
      }
      const retryAfterMs = parseRetryAfterMs(result?.retryAfter);
      const delayMs = Math.max(retryAfterMs, baseBackoffMs * 2 ** attempt);
      await sleepImpl(delayMs, signal);
    }
    return lastResult;
  }

  async function fetchAllTimeSolved(username, { signal } = {}) {
    const url = `${API_BASE}/user/ac_rank?user=${encodeURIComponent(username)}`;
    const result = await fetchJsonWithRetry(url, { signal });
    if (!result?.ok || !result.data || typeof result.data.count !== "number") {
      if (result?.status === 404) {
        return { ok: true, count: 0 };
      }
      return { ok: false, count: null, status: result?.status ?? 0 };
    }
    return { ok: true, count: result.data.count };
  }

  function mergeAcceptedSubmissions(record, submissions, rangeStartSec, rangeEndSec) {
    const daySets = new Map();
    let changed = false;

    for (const sub of submissions) {
      if (!sub || sub.result !== "AC") continue;
      const epochSec = sub.epoch_second;
      const problemId = sub.problem_id;
      if (typeof epochSec !== "number" || !Number.isFinite(epochSec)) continue;
      if (epochSec < rangeStartSec || epochSec >= rangeEndSec) continue;
      if (typeof problemId !== "string" || !problemId) continue;

      const dayKey = toDateKey(epochSec);
      let set = daySets.get(dayKey);
      if (!set) {
        set = new Set(record.dailyProblems[dayKey] || []);
        daySets.set(dayKey, set);
      }
      if (!set.has(problemId)) {
        set.add(problemId);
        changed = true;
      }
    }

    for (const [dayKey, set] of daySets.entries()) {
      record.dailyProblems[dayKey] = Array.from(set);
    }

    return changed;
  }

  /**
   * Ensure the user's activity cache covers `[startSec, endSec)` and (optionally)
   * refresh all-time solved count if missing or past the 12-hour TTL.
   *
   * Returns `{ ok, record, fetchedRequests, fromCache }`.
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

    const existing = readCachedActivity(username);
    const record = existing ? existing : createEmptyUserRecord(username, getTimezoneOffset());

    const isFresh = !forceRefresh && record.savedAt > 0 && nowMs - record.savedAt <= cacheTtlMs;

    // When the rolling/current window is still fresh and we previously covered up to
    // the crawl-lag buffer before `savedAt`, extend coverage through `nowSec + 1`
    // so reloads within the 12h TTL perform 0 network requests.
    const savedAtSec = Math.floor(record.savedAt / 1000);
    const hasRecentCoverage =
      isFresh &&
      record.coveredRanges.some(
        ([, end]) => end >= Math.max(0, savedAtSec - CRAWL_LAG_BUFFER_SEC - 60)
      );
    const effectiveCoverage = hasRecentCoverage
      ? mergeRanges([
          ...record.coveredRanges,
          [Math.max(0, savedAtSec - CRAWL_LAG_BUFFER_SEC - 1), nowSec + 1],
        ])
      : record.coveredRanges;

    const gaps = forceRefresh
      ? [[targetStart, targetEnd]]
      : subtractCoveredRanges(targetStart, targetEnd, effectiveCoverage);

    const needsAllTime =
      includeAllTime && (forceRefresh || record.allTimeSolved == null || !isFresh);

    if (gaps.length === 0 && !needsAllTime) {
      return { ok: true, record, fetchedRequests: 0, fromCache: true };
    }

    onFetchStart?.();

    let fetchedRequests = 0;
    let hadError = false;

    if (needsAllTime) {
      fetchedRequests += 1;
      const acResult = await fetchAllTimeSolved(username, { signal });
      if (acResult.ok && typeof acResult.count === "number") {
        record.allTimeSolved = acResult.count;
        persistUserRecord(username, record);
        onProgress?.(record);
      } else {
        hadError = true;
      }
    }

    for (const [gapStart, gapEnd] of gaps) {
      let cursor = gapStart;
      let pagesFetched = 0;
      let gapCompleted = false;

      while (cursor < gapEnd && pagesFetched < maxPagesPerGap) {
        if (pagesFetched > 0 && pageDelayMs > 0) {
          await sleepImpl(pageDelayMs, signal);
        }
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }

        const url = `${API_BASE}/user/submissions?user=${encodeURIComponent(username)}&from_second=${cursor}`;
        fetchedRequests += 1;
        pagesFetched += 1;

        const resp = await fetchJsonWithRetry(url, { signal });
        if (!resp?.ok || !Array.isArray(resp.data)) {
          hadError = true;
          break;
        }

        const batch = resp.data;
        if (batch.length === 0) {
          gapCompleted = true;
          break;
        }

        mergeAcceptedSubmissions(record, batch, gapStart, gapEnd);

        const lastSub = batch[batch.length - 1];
        const lastEpoch = typeof lastSub?.epoch_second === "number" ? lastSub.epoch_second : null;

        if (lastEpoch == null || lastEpoch >= gapEnd || batch.length < SUBMISSIONS_PAGE_SIZE) {
          gapCompleted = true;
          // Record incremental progress immediately
          const coveredEnd = Math.min(gapEnd, safeRecentEndSec);
          if (coveredEnd > gapStart) {
            record.coveredRanges = mergeRanges([...record.coveredRanges, [gapStart, coveredEnd]]);
          }
          persistUserRecord(username, record);
          onProgress?.(record);
          break;
        }

        // Advance cursor safely: re-read the boundary second when progress was made
        // so same-second submissions across the 500-item boundary are never dropped,
        // and advance by +1 if all 500 submissions shared the same second.
        const nextCursor = lastEpoch > cursor ? lastEpoch : lastEpoch + 1;
        if (lastEpoch > gapStart) {
          const partialCoveredEnd = Math.min(lastEpoch, safeRecentEndSec);
          if (partialCoveredEnd > gapStart) {
            record.coveredRanges = mergeRanges([
              ...record.coveredRanges,
              [gapStart, partialCoveredEnd],
            ]);
          }
        }
        persistUserRecord(username, record);
        onProgress?.(record);
        cursor = nextCursor;
      }

      if (gapCompleted) {
        const coveredEnd = Math.min(gapEnd, safeRecentEndSec);
        if (coveredEnd > gapStart) {
          record.coveredRanges = mergeRanges([...record.coveredRanges, [gapStart, coveredEnd]]);
        }
      }
    }

    if (!hadError) {
      // Only update the rolling-window freshness timestamp when the requested range
      // reaches the present (or when ac_rank was refreshed without errors).
      if (targetEnd >= safeRecentEndSec || needsAllTime) {
        record.savedAt = nowImpl();
      }
    }

    const saved = persistUserRecord(username, record);
    return {
      ok: !hadError,
      record: saved,
      fetchedRequests,
      fromCache: false,
    };
  }

  return {
    readCachedActivity,
    ensureRangeLoaded,
  };
}
