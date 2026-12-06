import {
  extractSubmissionId,
  parseSubmissionsDocument,
  parseUserProfileDocument,
} from "./parsers.js";

const PENDING_VERDICTS = new Set(["WJ", "WR", ""]);

/**
 * Compute a delta-pagination watermark from a user's cached out-of-contest submissions.
 * If any cached submission has a pending verdict (`WJ`/`WR`), marks `hasPendingVerdict: true`
 * so the next fetch refreshes without stopping early.
 */
export function computeSubmissionWatermark(submissions) {
  if (!Array.isArray(submissions) || submissions.length === 0) {
    return { latestSubmissionId: null, latestTimestampMs: null, hasPendingVerdict: false };
  }

  let latestSubmissionId = null;
  let latestTimestampMs = null;

  for (const sub of submissions) {
    if (!sub) continue;
    if (PENDING_VERDICTS.has(sub.status || "")) {
      return { latestSubmissionId: null, latestTimestampMs: null, hasPendingVerdict: true };
    }
    const subId =
      typeof sub.submissionId === "number"
        ? sub.submissionId
        : extractSubmissionId(sub.submissionUrl);
    if (subId != null && (latestSubmissionId == null || subId > latestSubmissionId)) {
      latestSubmissionId = subId;
    }
    if (
      typeof sub.timestampMs === "number" &&
      (latestTimestampMs == null || sub.timestampMs > latestTimestampMs)
    ) {
      latestTimestampMs = sub.timestampMs;
    }
  }

  return { latestSubmissionId, latestTimestampMs, hasPendingVerdict: false };
}

/**
 * Merge newly fetched delta submissions with previously cached submissions,
 * deduplicating by submissionId (or fallback tuple) and ordering newest-first.
 */
export function mergeSubmissions(freshSubmissions, cachedSubmissions) {
  const merged = [];
  const seen = new Set();

  const add = (sub) => {
    if (!sub) return;
    const subId =
      typeof sub.submissionId === "number"
        ? sub.submissionId
        : extractSubmissionId(sub.submissionUrl);
    const dedupKey =
      subId != null
        ? `id:${subId}`
        : `ts:${sub.timestampMs}|${sub.taskScreenName}|${sub.status}|${sub.score}|${sub.submissionUrl || ""}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    merged.push(subId != null && sub.submissionId == null ? { ...sub, submissionId: subId } : sub);
  };

  for (const sub of freshSubmissions || []) add(sub);
  for (const sub of cachedSubmissions || []) add(sub);

  merged.sort((a, b) => {
    if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
    return (b.submissionId || 0) - (a.submissionId || 0);
  });

  return merged;
}

const DEFAULT_UPSOLVE_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PROFILE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_CACHED_CONTESTS = 30;
const DEFAULT_MAX_CONCURRENCY = 10;
const DEFAULT_MIN_CONCURRENCY = 2;
const DEFAULT_PROFILE_CONCURRENCY = 4;
const DEFAULT_MAX_PAGES_PER_USER = 5;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 600;
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 5_000;
const UPSOLVE_CONTEST_CACHE_PREFIX = "au_upsolve_contest_v1_";
const UPSOLVE_CACHE_INDEX_KEY = "au_upsolve_index_v1";
const UPSOLVE_ACTIVITY_KEY = "au_upsolve_activity_v1";
const LAST_FAV_ONLY_KEY = "au_last_fav_only_v1";
const LAST_USER_KEY = "au_last_user_v1";
const MAX_TRACKED_ACTIVITY_USERS = 300;
const MAX_ACTIVITY_CONTESTS_PER_USER = 10;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultParseHtml(html) {
  const parser = new DOMParser();
  return parser.parseFromString(html, "text/html");
}

function parseRetryAfterMs(resp) {
  const raw = resp?.headers?.get?.("Retry-After");
  if (!raw) return 0;
  const seconds = Number.parseFloat(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
}

/**
 * AIMD adaptive concurrency limiter with shared 429 cooldown.
 * Starts at `maxConcurrency` (exploiting HTTP/2 multiplexing), halves concurrency
 * on HTTP 429 with jittered exponential backoff, and recovers additively after
 * sustained clean responses.
 */
function createAdaptiveLimiter({
  maxConcurrency,
  minConcurrency,
  baseBackoffMs,
  sleepImpl,
  nowImpl,
  randomImpl,
}) {
  let limit = Math.max(1, maxConcurrency);
  const floor = Math.max(1, Math.min(minConcurrency, limit));
  let inFlight = 0;
  let consecutiveSuccesses = 0;
  let cooldownPromise = null;
  let cooldownEndMs = 0;
  const waiters = [];

  function wakeWaiters() {
    while (inFlight < limit && waiters.length > 0) {
      const next = waiters.shift();
      inFlight += 1;
      next();
    }
  }

  async function run(fn) {
    while (true) {
      if (cooldownPromise) {
        await cooldownPromise;
        continue;
      }

      if (inFlight < limit) {
        inFlight += 1;
      } else {
        await new Promise((resolve) => waiters.push(resolve));
        if (cooldownPromise) {
          inFlight = Math.max(0, inFlight - 1);
          const activeCooldown = cooldownPromise;
          await activeCooldown;
          wakeWaiters();
          continue;
        }
      }

      try {
        return await fn();
      } finally {
        inFlight = Math.max(0, inFlight - 1);
        wakeWaiters();
      }
    }
  }

  function onSuccess() {
    consecutiveSuccesses += 1;
    if (limit < maxConcurrency && consecutiveSuccesses >= limit * 2) {
      limit += 1;
      consecutiveSuccesses = 0;
      wakeWaiters();
    }
  }

  function onRateLimit(attempt, resp) {
    limit = Math.max(floor, Math.floor(limit / 2));
    consecutiveSuccesses = 0;
    const jitter = 0.85 + 0.3 * randomImpl();
    const computedMs = Math.round(baseBackoffMs * 2 ** attempt * jitter);
    const delayMs = Math.max(computedMs, parseRetryAfterMs(resp));
    const targetEnd = nowImpl() + delayMs;

    if (!cooldownPromise || targetEnd > cooldownEndMs) {
      cooldownEndMs = targetEnd;
      const p = Promise.resolve(sleepImpl(delayMs)).then(() => {
        if (cooldownPromise === p) {
          cooldownPromise = null;
          cooldownEndMs = 0;
        }
      });
      cooldownPromise = p;
    }

    return cooldownPromise;
  }

  return {
    run,
    onSuccess,
    onRateLimit,
    getLimit: () => limit,
  };
}

/**
 * Deep AtCoder HTTP + caching client.
 * Handles submission pagination, adaptive HTTP/2 concurrency pooling, AIMD HTTP 429 retry,
 * persistent per-user contest upsolve caching (LRU), and 24-hour user profile caching.
 */
export function createAtCoderClient({
  fetchImpl = (...args) => fetch(...args),
  parseHtml = defaultParseHtml,
  parseSubmissions = parseSubmissionsDocument,
  parseUserProfile = parseUserProfileDocument,
  sessionStorageImpl = typeof sessionStorage !== "undefined" ? sessionStorage : null,
  localStorageImpl = typeof localStorage !== "undefined" ? localStorage : null,
  sleepImpl = defaultSleep,
  nowImpl = () => Date.now(),
  randomImpl = Math.random,
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  minConcurrency = DEFAULT_MIN_CONCURRENCY,
  maxPagesPerUser = DEFAULT_MAX_PAGES_PER_USER,
  rateLimitBackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
  maxRateLimitRetries = DEFAULT_MAX_RATE_LIMIT_RETRIES,
  upsolveCacheTtlMs = DEFAULT_UPSOLVE_CACHE_TTL_MS,
  profileCacheTtlMs = DEFAULT_PROFILE_CACHE_TTL_MS,
  maxCachedContests = DEFAULT_MAX_CACHED_CONTESTS,
} = {}) {
  const profileInFlight = new Map();
  const contestCacheMemory = new Map();
  const prefetchedPage1 = new Map();
  let activityMemory = null;
  const limiter = createAdaptiveLimiter({
    maxConcurrency,
    minConcurrency,
    baseBackoffMs: rateLimitBackoffMs,
    sleepImpl,
    nowImpl,
    randomImpl,
  });

  function getContestCacheKey(contestId) {
    return `${UPSOLVE_CONTEST_CACHE_PREFIX}${contestId}`;
  }

  function getTasksStatusCacheKey(contestId) {
    return `au_tasks_status_v1_${contestId}`;
  }

  function getProfileCacheKey(username) {
    return `au_user_profile_v2_${username.toLowerCase()}`;
  }

  function readLastFavOnly() {
    if (!localStorageImpl) return null;
    try {
      const raw = localStorageImpl.getItem(LAST_FAV_ONLY_KEY);
      if (raw === "true") return true;
      if (raw === "false") return false;
      return null;
    } catch (_) {
      return null;
    }
  }

  function writeLastFavOnly(value) {
    if (!localStorageImpl || typeof value !== "boolean") return;
    try {
      localStorageImpl.setItem(LAST_FAV_ONLY_KEY, value ? "true" : "false");
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function readLastUser() {
    if (!localStorageImpl) return null;
    try {
      const raw = localStorageImpl.getItem(LAST_USER_KEY);
      return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
    } catch (_) {
      return null;
    }
  }

  function writeLastUser(username) {
    if (!localStorageImpl || typeof username !== "string" || username.trim().length === 0) return;
    try {
      localStorageImpl.setItem(LAST_USER_KEY, username.trim());
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function readStoredFavorites() {
    if (!localStorageImpl) return [];
    try {
      const raw = localStorageImpl.getItem("fav");
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((u) => typeof u === "string" && u.trim().length > 0)
        : [];
    } catch (_) {
      return [];
    }
  }

  function readStoredAtCoderFavOnly() {
    if (!localStorageImpl) return null;
    try {
      const raw = localStorageImpl.getItem("favOnly");
      if (raw === "true") return true;
      if (raw === "false") return false;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed === "boolean") return parsed;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  function readTasksStatusCache(contestId) {
    if (!sessionStorageImpl) return null;
    try {
      const raw = sessionStorageImpl.getItem(getTasksStatusCacheKey(contestId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.statuses || typeof parsed.statuses !== "object") return null;
      return parsed.statuses;
    } catch (_) {
      return null;
    }
  }

  function writeTasksStatusCache(contestId, statuses) {
    if (!sessionStorageImpl) return;
    try {
      sessionStorageImpl.setItem(
        getTasksStatusCacheKey(contestId),
        JSON.stringify({ savedAt: nowImpl(), statuses })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function readCacheIndex() {
    if (!localStorageImpl) return [];
    try {
      const raw = localStorageImpl.getItem(UPSOLVE_CACHE_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
    } catch (_) {
      return [];
    }
  }

  function writeCacheIndex(index) {
    if (!localStorageImpl) return;
    try {
      localStorageImpl.setItem(UPSOLVE_CACHE_INDEX_KEY, JSON.stringify(index));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function evictOldestCachedContest(excludeContestId) {
    if (!localStorageImpl) return false;
    const index = readCacheIndex();
    const targetIdx = index.findIndex((id) => id !== excludeContestId);
    if (targetIdx === -1) return false;
    const [evictedId] = index.splice(targetIdx, 1);
    contestCacheMemory.delete(evictedId);
    try {
      localStorageImpl.removeItem?.(getContestCacheKey(evictedId));
    } catch (_) {
      // Ignore storage errors
    }
    writeCacheIndex(index);
    return true;
  }

  function touchContestInLru(contestId) {
    if (!localStorageImpl) return;
    const index = readCacheIndex().filter((id) => id !== contestId);
    index.push(contestId);
    while (index.length > maxCachedContests) {
      const evictedId = index.shift();
      contestCacheMemory.delete(evictedId);
      try {
        localStorageImpl.removeItem?.(getContestCacheKey(evictedId));
      } catch (_) {
        // Ignore storage errors
      }
    }
    writeCacheIndex(index);
  }

  function loadContestCacheStore(contestId) {
    if (contestCacheMemory.has(contestId)) {
      return contestCacheMemory.get(contestId);
    }
    const emptyStore = { users: {} };
    if (!localStorageImpl) {
      contestCacheMemory.set(contestId, emptyStore);
      return emptyStore;
    }
    try {
      const raw = localStorageImpl.getItem(getContestCacheKey(contestId));
      if (!raw) {
        contestCacheMemory.set(contestId, emptyStore);
        return emptyStore;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.users !== "object" || parsed.users === null) {
        contestCacheMemory.set(contestId, emptyStore);
        return emptyStore;
      }
      contestCacheMemory.set(contestId, parsed);
      return parsed;
    } catch (_) {
      contestCacheMemory.set(contestId, emptyStore);
      return emptyStore;
    }
  }

  function persistContestCacheStore(contestId, store) {
    if (!localStorageImpl) return;
    const key = getContestCacheKey(contestId);
    const payload = JSON.stringify(store);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        localStorageImpl.setItem(key, payload);
        touchContestInLru(contestId);
        return;
      } catch (_) {
        if (!evictOldestCachedContest(contestId)) {
          return;
        }
      }
    }
  }

  /**
   * Read per-user cached upsolve entries for a contest.
   * Returns cached entries classified into fresh, stale, and missing users so
   * callers can paint stale data immediately (SWR) and revalidate only stale/missing users.
   */
  function readContestUserUpsolvesCache(contestId, targetUsers, { forceStale = false } = {}) {
    const store = loadContestCacheStore(contestId);
    const now = nowImpl();
    const entries = new Map();
    const freshUsers = [];
    const staleUsers = [];
    const missingUsers = [];

    for (const username of targetUsers) {
      const key = username.toLowerCase();
      const raw = store.users[key];
      if (!raw || !Array.isArray(raw.submissions)) {
        missingUsers.push(username);
        continue;
      }
      const isFresh =
        !forceStale && typeof raw.savedAt === "number" && now - raw.savedAt <= upsolveCacheTtlMs;
      entries.set(key, {
        username: raw.username || username,
        savedAt: raw.savedAt,
        userRatingClass: raw.userRatingClass || null,
        submissions: raw.submissions,
        isFresh,
      });
      if (isFresh) {
        freshUsers.push(username);
      } else {
        staleUsers.push(username);
      }
    }

    return { entries, freshUsers, staleUsers, missingUsers };
  }

  /**
   * Read per-user upsolve activity stats used to prioritize likely upsolvers.
   */
  function readUpsolveActivity() {
    if (activityMemory) return activityMemory;
    if (!localStorageImpl) {
      activityMemory = {};
      return activityMemory;
    }
    try {
      const raw = localStorageImpl.getItem(UPSOLVE_ACTIVITY_KEY);
      if (!raw) {
        activityMemory = {};
        return activityMemory;
      }
      const parsed = JSON.parse(raw);
      activityMemory = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      return activityMemory;
    } catch (_) {
      activityMemory = {};
      return activityMemory;
    }
  }

  /**
   * Record that a user had out-of-contest upsolve activity in `contestId` so
   * future standings loads fetch frequent/recent upsolvers first.
   */
  function recordUpsolveActivity(username, contestId, hasAnyActivity) {
    if (!hasAnyActivity || !username || !contestId) return;
    const stats = readUpsolveActivity();
    const key = username.toLowerCase();
    const existing = stats[key];
    const prevContests = Array.isArray(existing?.hitContests) ? existing.hitContests : [];
    const nextContests = prevContests.filter((id) => id !== contestId);
    nextContests.push(contestId);
    if (nextContests.length > MAX_ACTIVITY_CONTESTS_PER_USER) {
      nextContests.splice(0, nextContests.length - MAX_ACTIVITY_CONTESTS_PER_USER);
    }

    stats[key] = {
      hitContests: nextContests,
      lastHitAt: nowImpl(),
    };

    const keys = Object.keys(stats);
    if (keys.length > MAX_TRACKED_ACTIVITY_USERS) {
      keys.sort((a, b) => (stats[a]?.lastHitAt || 0) - (stats[b]?.lastHitAt || 0));
      const toRemove = keys.length - MAX_TRACKED_ACTIVITY_USERS;
      for (let i = 0; i < toRemove; i++) {
        delete stats[keys[i]];
      }
    }

    if (!localStorageImpl) return;
    try {
      localStorageImpl.setItem(UPSOLVE_ACTIVITY_KEY, JSON.stringify(stats));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  /**
   * Persist a single user's out-of-contest submissions for a contest into the
   * bounded LRU localStorage cache.
   */
  function writeContestUserUpsolveCache(contestId, username, { submissions, userRatingClass }) {
    const store = loadContestCacheStore(contestId);
    const key = username.toLowerCase();
    store.users[key] = {
      username,
      savedAt: nowImpl(),
      userRatingClass: userRatingClass || null,
      submissions: Array.isArray(submissions) ? submissions : [],
    };
    persistContestCacheStore(contestId, store);
  }

  function readCachedUserProfile(username) {
    if (!localStorageImpl) return null;
    try {
      const raw = localStorageImpl.getItem(getProfileCacheKey(username));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || nowImpl() - parsed.savedAt > profileCacheTtlMs) return null;
      return parsed.profile || null;
    } catch (_) {
      return null;
    }
  }

  function writeCachedUserProfile(username, profile) {
    if (!localStorageImpl) return;
    try {
      localStorageImpl.setItem(
        getProfileCacheKey(username),
        JSON.stringify({ savedAt: nowImpl(), profile })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  async function fetchWithRetry(url) {
    let resp = null;
    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      resp = await limiter.run(() => fetchImpl(url, { credentials: "same-origin" }));
      if (resp.status !== 429) {
        if (resp.ok) {
          limiter.onSuccess();
        }
        return resp;
      }
      if (attempt < maxRateLimitRetries) {
        await limiter.onRateLimit(attempt, resp);
      }
    }
    return resp;
  }

  async function fetchParsedSubmissionsPage(contestId, username, page) {
    const url = `/contests/${encodeURIComponent(contestId)}/submissions?f.User=${encodeURIComponent(username)}&page=${page}`;
    const resp = await fetchWithRetry(url);
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        submissions: [],
        hasNextPage: false,
        userRatingClass: null,
      };
    }
    if (typeof resp.url === "string" && resp.url.includes("/login")) {
      return {
        ok: false,
        status: 401,
        submissions: [],
        hasNextPage: false,
        userRatingClass: null,
      };
    }

    const html = await resp.text();
    const doc = parseHtml(html);
    const { submissions, hasNextPage, userRatingClass } = parseSubmissions(doc);
    return { ok: true, status: resp.status, submissions, hasNextPage, userRatingClass };
  }

  function getPrefetchKey(contestId, username) {
    return `${contestId}:${username.toLowerCase()}`;
  }

  /**
   * Speculatively prefetch page 1 for the top `waveSize` prioritized users at `document_start`,
   * before `endTimeMs` or `#standings-tbody` are available. Aborts remaining queued wave requests
   * immediately if AtCoder returns 401/403/404 (e.g. ongoing contest or restricted submissions).
   */
  function prefetchContestWave1(contestId, usernames, { waveSize = maxConcurrency } = {}) {
    if (!contestId || !Array.isArray(usernames) || usernames.length === 0) return [];
    const wave = usernames.slice(0, Math.max(0, waveSize));
    const started = [];
    let aborted = false;

    for (const username of wave) {
      const cacheKey = getPrefetchKey(contestId, username);
      if (prefetchedPage1.has(cacheKey)) continue;

      started.push(username);
      const promise = (async () => {
        if (aborted) {
          return {
            ok: false,
            status: 0,
            submissions: [],
            hasNextPage: false,
            userRatingClass: null,
          };
        }
        try {
          const parsed = await fetchParsedSubmissionsPage(contestId, username, 1);
          if (
            !parsed.ok &&
            (parsed.status === 401 || parsed.status === 403 || parsed.status === 404)
          ) {
            aborted = true;
          }
          return parsed;
        } catch (_) {
          return {
            ok: false,
            status: 0,
            submissions: [],
            hasNextPage: false,
            userRatingClass: null,
          };
        }
      })();

      prefetchedPage1.set(cacheKey, promise);
    }

    return started;
  }

  async function fetchUserOutOfContestSubmissions(
    contestId,
    username,
    endTimeMs,
    { stopAtSubmissionId = null, stopAtTimestampMs = null } = {}
  ) {
    const collected = [];
    let discoveredRatingClass = null;
    const incremental = stopAtSubmissionId != null || stopAtTimestampMs != null;
    let reachedWatermark = false;

    for (let page = 1; page <= maxPagesPerUser; page++) {
      let pageResult = null;
      if (page === 1) {
        const cacheKey = getPrefetchKey(contestId, username);
        if (prefetchedPage1.has(cacheKey)) {
          const prefetchedPromise = prefetchedPage1.get(cacheKey);
          prefetchedPage1.delete(cacheKey);
          const prefetched = await prefetchedPromise;
          if (prefetched && prefetched.status !== 0) {
            pageResult = prefetched;
          }
        }
      }

      if (!pageResult) {
        pageResult = await fetchParsedSubmissionsPage(contestId, username, page);
      }

      if (!pageResult.ok) {
        if (page === 1) {
          return {
            ok: false,
            submissions: [],
            userRatingClass: null,
            incremental,
            reachedWatermark: false,
          };
        }
        break;
      }

      const { submissions, hasNextPage, userRatingClass } = pageResult;
      if (userRatingClass && !discoveredRatingClass) {
        discoveredRatingClass = userRatingClass;
      }
      if (submissions.length === 0) break;

      let reachedContestPeriod = false;
      for (const sub of submissions) {
        const subId =
          typeof sub.submissionId === "number"
            ? sub.submissionId
            : extractSubmissionId(sub.submissionUrl);

        if (stopAtSubmissionId != null && subId != null && subId <= stopAtSubmissionId) {
          reachedWatermark = true;
          break;
        }
        if (
          stopAtSubmissionId == null &&
          stopAtTimestampMs != null &&
          sub.timestampMs <= stopAtTimestampMs
        ) {
          reachedWatermark = true;
          break;
        }

        if (sub.timestampMs > endTimeMs) {
          collected.push(sub);
        } else {
          reachedContestPeriod = true;
        }
      }

      if (reachedWatermark || reachedContestPeriod || !hasNextPage) {
        break;
      }
    }

    return {
      ok: true,
      submissions: collected,
      userRatingClass: discoveredRatingClass,
      incremental,
      reachedWatermark,
    };
  }

  /**
   * Fetch out-of-contest submissions for all targetUsers using a concurrent worker pool.
   * Calls `onUserFetched(username, { ok, submissions, userRatingClass, incremental, reachedWatermark })`
   * as each user completes. When `getUserWatermark(username)` returns a settled watermark,
   * pagination stops early once previously cached submissions are reached.
   */
  async function fetchContestOutOfContestSubmissions(
    contestId,
    targetUsers,
    endTimeMs,
    { onUserFetched, getUserWatermark } = {}
  ) {
    let nextIndex = 0;

    async function worker() {
      while (nextIndex < targetUsers.length) {
        const username = targetUsers[nextIndex++];
        try {
          const watermark = getUserWatermark ? getUserWatermark(username) : null;
          const stopOptions =
            watermark && !watermark.hasPendingVerdict
              ? {
                  stopAtSubmissionId: watermark.latestSubmissionId ?? null,
                  stopAtTimestampMs: watermark.latestTimestampMs ?? null,
                }
              : {};
          const result = await fetchUserOutOfContestSubmissions(
            contestId,
            username,
            endTimeMs,
            stopOptions
          );
          if (onUserFetched && result.ok) {
            onUserFetched(username, result);
          }
        } catch (_) {
          // Ignore individual user fetch errors so remaining users still load
        }
      }
    }

    const workerCount = Math.min(maxConcurrency, targetUsers.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  /**
   * Fetch and cache a user's AtCoder profile decorations (`ratingClass`, `flagSrc`, `iconSrc`).
   * Deduplicates concurrent/repeat requests for the same username during a page visit.
   */
  async function fetchUserProfile(username) {
    const key = username.toLowerCase();
    const cached = readCachedUserProfile(username);
    if (cached) return cached;

    if (profileInFlight.has(key)) {
      return profileInFlight.get(key);
    }

    const request = (async () => {
      try {
        const resp = await fetchWithRetry(`/users/${encodeURIComponent(username)}`);
        if (!resp.ok) return null;
        const html = await resp.text();
        const doc = parseHtml(html);
        const profile = parseUserProfile(doc, username);
        writeCachedUserProfile(username, profile);
        return profile;
      } catch (_) {
        return null;
      }
    })();

    profileInFlight.set(key, request);
    return request;
  }

  /**
   * Fetch multiple user profiles with bounded concurrency, invoking
   * `onProfileFetched(username, profile)` as each completes.
   */
  async function fetchUserProfiles(usernames, { onProfileFetched } = {}) {
    if (!Array.isArray(usernames) || usernames.length === 0) return;
    let nextIndex = 0;
    const concurrency = Math.min(DEFAULT_PROFILE_CONCURRENCY, maxConcurrency, usernames.length);

    async function worker() {
      while (nextIndex < usernames.length) {
        const username = usernames[nextIndex++];
        const profile = await fetchUserProfile(username);
        if (profile && onProfileFetched) {
          onProfileFetched(username, profile);
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  /**
   * Fetch the logged-in user's submissions for a contest via `/submissions/me`.
   * Returns `null` if the user is not logged in or the request fails.
   * Stops pagination early if `stopWhen(collected)` returns true.
   */
  async function fetchMyContestSubmissions(contestId, { maxPages = 10, stopWhen } = {}) {
    const collected = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = `/contests/${encodeURIComponent(contestId)}/submissions/me?page=${page}`;
      const resp = await fetchWithRetry(url);
      if (!resp.ok) {
        return page === 1 ? null : collected;
      }
      if (typeof resp.url === "string" && resp.url.includes("/login")) {
        return null;
      }

      const html = await resp.text();
      const doc = parseHtml(html);
      const { submissions, hasNextPage } = parseSubmissions(doc);
      if (submissions.length === 0) break;

      collected.push(...submissions);

      if (!hasNextPage || stopWhen?.(collected)) {
        break;
      }
    }

    return collected;
  }

  return {
    readContestUserUpsolvesCache,
    writeContestUserUpsolveCache,
    readUpsolveActivity,
    recordUpsolveActivity,
    readLastFavOnly,
    writeLastFavOnly,
    readLastUser,
    writeLastUser,
    readStoredFavorites,
    readStoredAtCoderFavOnly,
    readTasksStatusCache,
    writeTasksStatusCache,
    prefetchContestWave1,
    fetchContestOutOfContestSubmissions,
    fetchMyContestSubmissions,
    readCachedUserProfile,
    fetchUserProfile,
    fetchUserProfiles,
    getConcurrencyLimit: () => limiter.getLimit(),
  };
}
