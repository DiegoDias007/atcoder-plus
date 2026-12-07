import {
  extractSubmissionId,
  isPendingVerdict,
  parseSubmissionsDocument,
  parseUserProfileDocument,
} from "./parsers.js";

/**
 * Compute a delta-pagination watermark from a user's cached out-of-contest submissions.
 * If any cached submission has a pending verdict (`WJ`/`WR`/`12/45`), marks
 * `hasPendingVerdict: true` so the next fetch refreshes without stopping early.
 */
export function computeSubmissionWatermark(submissions) {
  if (!Array.isArray(submissions) || submissions.length === 0) {
    return { latestSubmissionId: null, latestTimestampMs: null, hasPendingVerdict: false };
  }

  let latestSubmissionId = null;
  let latestTimestampMs = null;

  for (const sub of submissions) {
    if (!sub) continue;
    if (isPendingVerdict(sub.status)) {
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
const DEFAULT_MAX_CACHED_PROFILES = 150;
const DEFAULT_MAX_CONCURRENCY = 3;
const DEFAULT_MIN_CONCURRENCY = 1;
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 250;
const DEFAULT_PROFILE_CONCURRENCY = 2;
const DEFAULT_MAX_PAGES_PER_USER = 10;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 1000;
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 10_000;
const UPSOLVE_CONTEST_CACHE_PREFIX = "au_upsolve_contest_v1_";
const UPSOLVE_CACHE_INDEX_KEY = "au_upsolve_index_v1";
const UPSOLVE_ACTIVITY_KEY = "au_upsolve_activity_v1";
const PROFILE_CACHE_INDEX_KEY = "au_user_profile_index_v1";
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
 * Paced AIMD adaptive concurrency limiter with shared 429 cooldown.
 * Bounds both concurrency and request launch spacing (`minRequestIntervalMs`),
 * halves concurrency on HTTP 429 with jittered exponential backoff, ignores
 * pre-429 in-flight responses via a rate-limit epoch, and recovers additively
 * after sustained clean responses.
 */
function createAdaptiveLimiter({
  maxConcurrency,
  minConcurrency,
  minRequestIntervalMs,
  baseBackoffMs,
  sleepImpl,
  nowImpl,
  randomImpl,
}) {
  let limit = Math.max(1, maxConcurrency);
  const floor = Math.max(1, Math.min(minConcurrency, limit));
  const intervalMs = Math.max(0, minRequestIntervalMs);
  let inFlight = 0;
  let consecutiveSuccesses = 0;
  let rateLimitEpoch = 0;
  let cooldownPromise = null;
  let cooldownEndMs = 0;
  let nextDispatchMs = 0;
  const waiters = [];

  function wakeWaiters() {
    if (cooldownPromise) return;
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

      let abortedForCooldown = false;
      try {
        if (intervalMs > 0) {
          const now = nowImpl();
          const scheduledAt = Math.max(now, nextDispatchMs);
          nextDispatchMs = scheduledAt + intervalMs;
          const waitMs = scheduledAt - now;
          if (waitMs > 0) {
            await sleepImpl(waitMs);
            if (cooldownPromise) {
              abortedForCooldown = true;
            }
          }
        }
        if (abortedForCooldown) {
          continue;
        }
        const requestEpoch = rateLimitEpoch;
        return await fn(requestEpoch);
      } finally {
        inFlight = Math.max(0, inFlight - 1);
        wakeWaiters();
      }
    }
  }

  function onSuccess(requestEpoch) {
    if (cooldownPromise || requestEpoch !== rateLimitEpoch) {
      return;
    }
    consecutiveSuccesses += 1;
    if (limit < maxConcurrency && consecutiveSuccesses >= limit * 2) {
      limit += 1;
      consecutiveSuccesses = 0;
      wakeWaiters();
    }
  }

  function onRateLimit(attempt, resp) {
    rateLimitEpoch += 1;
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
          nextDispatchMs = 0;
          wakeWaiters();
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
 * Handles submission pagination, paced adaptive concurrency pooling, AIMD HTTP 429 retry,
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
  minRequestIntervalMs = DEFAULT_MIN_REQUEST_INTERVAL_MS,
  maxPagesPerUser = DEFAULT_MAX_PAGES_PER_USER,
  rateLimitBackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
  maxRateLimitRetries = DEFAULT_MAX_RATE_LIMIT_RETRIES,
  upsolveCacheTtlMs = DEFAULT_UPSOLVE_CACHE_TTL_MS,
  profileCacheTtlMs = DEFAULT_PROFILE_CACHE_TTL_MS,
  maxCachedContests = DEFAULT_MAX_CACHED_CONTESTS,
  maxCachedProfiles = DEFAULT_MAX_CACHED_PROFILES,
} = {}) {
  const profileInFlight = new Map();
  const contestCacheMemory = new Map();
  let activityMemory = null;
  const limiter = createAdaptiveLimiter({
    maxConcurrency,
    minConcurrency,
    minRequestIntervalMs,
    baseBackoffMs: rateLimitBackoffMs,
    sleepImpl,
    nowImpl,
    randomImpl,
  });

  function getContestCacheKey(contestId) {
    return `${UPSOLVE_CONTEST_CACHE_PREFIX}${contestId}`;
  }

  function getTasksStatusCacheKey(contestId) {
    return `au_tasks_status_v2_${contestId}`;
  }

  function getProfileCacheKey(username) {
    return `au_user_profile_v2_${username.toLowerCase()}`;
  }

  function readTasksStatusCacheEntry(contestId) {
    if (!sessionStorageImpl) return null;
    try {
      const raw = sessionStorageImpl.getItem(getTasksStatusCacheKey(contestId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.statuses || typeof parsed.statuses !== "object") return null;
      return {
        statuses: parsed.statuses,
        submissions: Array.isArray(parsed.submissions) ? parsed.submissions : null,
      };
    } catch (_) {
      return null;
    }
  }

  function readTasksStatusCache(contestId) {
    return readTasksStatusCacheEntry(contestId)?.statuses || null;
  }

  function writeTasksStatusCache(contestId, statuses, submissions = null) {
    if (!sessionStorageImpl) return;
    try {
      const compactSubs = Array.isArray(submissions)
        ? submissions.map((s) => ({
            submissionId: s.submissionId ?? null,
            timestampMs: s.timestampMs,
            taskScreenName: s.taskScreenName,
            status: s.status,
          }))
        : null;
      sessionStorageImpl.setItem(
        getTasksStatusCacheKey(contestId),
        JSON.stringify({ savedAt: nowImpl(), statuses, submissions: compactSubs })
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

  function readProfileCacheIndex() {
    if (!localStorageImpl) return [];
    try {
      const raw = localStorageImpl.getItem(PROFILE_CACHE_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((u) => typeof u === "string") : [];
    } catch (_) {
      return [];
    }
  }

  function writeProfileCacheIndex(index) {
    if (!localStorageImpl) return;
    try {
      localStorageImpl.setItem(PROFILE_CACHE_INDEX_KEY, JSON.stringify(index));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function evictOldestCachedProfile(excludeLower) {
    if (!localStorageImpl) return false;
    const index = readProfileCacheIndex();
    const targetIdx = index.findIndex((u) => u !== excludeLower);
    if (targetIdx === -1) return false;
    const [evicted] = index.splice(targetIdx, 1);
    try {
      localStorageImpl.removeItem?.(getProfileCacheKey(evicted));
    } catch (_) {
      // Ignore storage errors
    }
    writeProfileCacheIndex(index);
    return true;
  }

  function touchProfileInLru(lower) {
    if (!localStorageImpl) return;
    const index = readProfileCacheIndex().filter((u) => u !== lower);
    index.push(lower);
    while (index.length > maxCachedProfiles) {
      const evicted = index.shift();
      try {
        localStorageImpl.removeItem?.(getProfileCacheKey(evicted));
      } catch (_) {
        // Ignore storage errors
      }
    }
    writeProfileCacheIndex(index);
  }

  function readCachedUserProfile(username) {
    if (!localStorageImpl) return null;
    try {
      const key = getProfileCacheKey(username);
      const raw = localStorageImpl.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || nowImpl() - parsed.savedAt > profileCacheTtlMs) {
        try {
          localStorageImpl.removeItem?.(key);
        } catch (_) {
          // Ignore storage errors
        }
        return null;
      }
      return parsed.profile || null;
    } catch (_) {
      return null;
    }
  }

  function writeCachedUserProfile(username, profile) {
    if (!localStorageImpl) return;
    const lower = username.toLowerCase();
    const key = getProfileCacheKey(username);
    const payload = JSON.stringify({ savedAt: nowImpl(), profile });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        localStorageImpl.setItem(key, payload);
        touchProfileInLru(lower);
        return;
      } catch (_) {
        if (!evictOldestCachedProfile(lower)) {
          return;
        }
      }
    }
  }

  async function fetchWithRetry(url) {
    let resp = null;
    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      let cooldown = null;
      let transientError = false;
      resp = await limiter.run(async (requestEpoch) => {
        let response;
        try {
          response = await fetchImpl(url, { credentials: "same-origin" });
        } catch (_) {
          transientError = true;
          return { ok: false, status: 0, text: async () => "" };
        }
        if (response.status === 429) {
          if (attempt < maxRateLimitRetries) {
            cooldown = limiter.onRateLimit(attempt, response);
          }
        } else if (response.status === 502 || response.status === 503 || response.status === 504) {
          transientError = true;
        } else if (response.ok) {
          limiter.onSuccess(requestEpoch);
        }
        return response;
      });
      if (resp.status !== 429 && !transientError) {
        return resp;
      }
      if (attempt >= maxRateLimitRetries) {
        return resp;
      }
      if (cooldown) {
        await cooldown;
      } else {
        const jitter = 0.85 + 0.3 * randomImpl();
        const delayMs = Math.max(
          Math.round(rateLimitBackoffMs * 2 ** attempt * jitter),
          parseRetryAfterMs(resp)
        );
        await sleepImpl(delayMs);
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
    const { submissions, hasNextPage, userRatingClass } = parseSubmissions(doc, {
      currentPage: page,
    });
    return { ok: true, status: resp.status, submissions, hasNextPage, userRatingClass };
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
      const pageResult = await fetchParsedSubmissionsPage(contestId, username, page);

      if (!pageResult.ok) {
        // Never return `ok: true` on a partial page failure so callers do not
        // overwrite a complete cached snapshot with truncated page-1-only data.
        return {
          ok: false,
          partial: page > 1,
          submissions: collected,
          userRatingClass: discoveredRatingClass,
          incremental,
          reachedWatermark: false,
        };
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
   * Returns `null` if the user is not logged in or any page fails (preventing partial overwrites).
   * Stops pagination early if `stopWhen(collected)` returns true or once a previously
   * cached watermark (`stopAtSubmissionId` / `stopAtTimestampMs`) is reached.
   */
  async function fetchMyContestSubmissions(
    contestId,
    { maxPages = 10, stopWhen, stopAtSubmissionId = null, stopAtTimestampMs = null } = {}
  ) {
    const collected = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = `/contests/${encodeURIComponent(contestId)}/submissions/me?page=${page}`;
      const resp = await fetchWithRetry(url);
      if (!resp.ok) {
        return null;
      }
      if (typeof resp.url === "string" && resp.url.includes("/login")) {
        return null;
      }

      const html = await resp.text();
      const doc = parseHtml(html);
      const { submissions, hasNextPage } = parseSubmissions(doc, { currentPage: page });
      if (submissions.length === 0) break;

      let reachedWatermark = false;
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
          typeof sub.timestampMs === "number" &&
          sub.timestampMs <= stopAtTimestampMs
        ) {
          reachedWatermark = true;
          break;
        }
        collected.push(sub);
      }

      if (reachedWatermark || !hasNextPage || stopWhen?.(collected)) {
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
    readTasksStatusCacheEntry,
    readTasksStatusCache,
    writeTasksStatusCache,
    fetchContestOutOfContestSubmissions,
    fetchMyContestSubmissions,
    readCachedUserProfile,
    fetchUserProfile,
    fetchUserProfiles,
    getConcurrencyLimit: () => limiter.getLimit(),
  };
}
