import { parseSubmissionsDocument, parseUserProfileDocument } from "./parsers.js";

const DEFAULT_UPSOLVE_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PROFILE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_CONCURRENCY = 6;
const DEFAULT_MAX_PAGES_PER_USER = 5;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 600;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultParseHtml(html) {
  const parser = new DOMParser();
  return parser.parseFromString(html, "text/html");
}

function normalizeUsersKey(targetUsers) {
  return [...targetUsers]
    .map((u) => u.toLowerCase())
    .sort()
    .join(",");
}

/**
 * Deep AtCoder HTTP + caching client.
 * Handles submission pagination, concurrent worker pooling, HTTP 429 retry,
 * contest upsolve session caching, and 24-hour user profile caching.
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
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  maxPagesPerUser = DEFAULT_MAX_PAGES_PER_USER,
  rateLimitBackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
  upsolveCacheTtlMs = DEFAULT_UPSOLVE_CACHE_TTL_MS,
  profileCacheTtlMs = DEFAULT_PROFILE_CACHE_TTL_MS,
} = {}) {
  const profileInFlight = new Map();

  function getContestCacheKey(contestId) {
    return `au_upsolve_v3_${contestId}`;
  }

  function getTasksStatusCacheKey(contestId) {
    return `au_tasks_status_v1_${contestId}`;
  }

  function getProfileCacheKey(username) {
    return `au_user_profile_v1_${username.toLowerCase()}`;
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

  function readContestUpsolvesCache(contestId, targetUsers) {
    if (!sessionStorageImpl) return null;
    try {
      const raw = sessionStorageImpl.getItem(getContestCacheKey(contestId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || nowImpl() - parsed.savedAt > upsolveCacheTtlMs) return null;
      if (parsed.usersKey !== normalizeUsersKey(targetUsers)) return null;
      return parsed.rows;
    } catch (_) {
      return null;
    }
  }

  function writeContestUpsolvesCache(contestId, targetUsers, rows) {
    if (!sessionStorageImpl) return;
    try {
      sessionStorageImpl.setItem(
        getContestCacheKey(contestId),
        JSON.stringify({
          savedAt: nowImpl(),
          usersKey: normalizeUsersKey(targetUsers),
          rows,
        })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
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
    let resp = await fetchImpl(url, { credentials: "same-origin" });
    if (resp.status === 429) {
      await sleepImpl(rateLimitBackoffMs);
      resp = await fetchImpl(url, { credentials: "same-origin" });
    }
    return resp;
  }

  async function fetchUserOutOfContestSubmissions(contestId, username, endTimeMs) {
    const collected = [];
    let discoveredRatingClass = null;

    for (let page = 1; page <= maxPagesPerUser; page++) {
      const url = `/contests/${encodeURIComponent(contestId)}/submissions?f.User=${encodeURIComponent(username)}&page=${page}`;
      const resp = await fetchWithRetry(url);
      if (!resp.ok) break;

      const html = await resp.text();
      const doc = parseHtml(html);
      const { submissions, hasNextPage, userRatingClass } = parseSubmissions(doc);
      if (userRatingClass && !discoveredRatingClass) {
        discoveredRatingClass = userRatingClass;
      }
      if (submissions.length === 0) break;

      let reachedContestPeriod = false;
      for (const sub of submissions) {
        if (sub.timestampMs > endTimeMs) {
          collected.push(sub);
        } else {
          reachedContestPeriod = true;
        }
      }

      if (reachedContestPeriod || !hasNextPage) {
        break;
      }
    }

    return { submissions: collected, userRatingClass: discoveredRatingClass };
  }

  /**
   * Fetch out-of-contest submissions for all targetUsers using a concurrent worker pool.
   * Calls `onUserFetched(username, { submissions, userRatingClass })` as each user completes.
   */
  async function fetchContestOutOfContestSubmissions(
    contestId,
    targetUsers,
    endTimeMs,
    { onUserFetched } = {}
  ) {
    let nextIndex = 0;

    async function worker() {
      while (nextIndex < targetUsers.length) {
        const username = targetUsers[nextIndex++];
        try {
          const result = await fetchUserOutOfContestSubmissions(contestId, username, endTimeMs);
          if (onUserFetched) {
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
    readContestUpsolvesCache,
    writeContestUpsolvesCache,
    readTasksStatusCache,
    writeTasksStatusCache,
    fetchContestOutOfContestSubmissions,
    fetchMyContestSubmissions,
    readCachedUserProfile,
    fetchUserProfile,
  };
}
