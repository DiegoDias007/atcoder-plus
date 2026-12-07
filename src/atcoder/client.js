import { createKvStore } from "../storage/kv-store.js";
import { createLruStore } from "../storage/lru.js";
import {
  extractSubmissionId,
  isPendingVerdict,
  parseSubmissionsDocument,
  parseUserProfileDocument,
  sliceMainContainerHtml,
} from "./parsers.js";

const UPSOLVE_PREFIX = "au_upsolve_contest_v1_";
const UPSOLVE_INDEX_KEY = "au_upsolve_index_v1";
const UPSOLVE_ACTIVITY_KEY = "au_upsolve_activity_v1";
const PROFILE_PREFIX = "au_user_profile_v2_";
const PROFILE_INDEX_KEY = "au_user_profile_index_v1";
const DAY_MS = 24 * 60 * 60 * 1000;
const TRANSIENT_STATUSES = new Set([502, 503, 504]);

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const defaultParseHtml = (html) =>
  new DOMParser().parseFromString(sliceMainContainerHtml(html), "text/html");

export function getAdaptiveUpsolveTtlMs(endTimeMs, nowMs, baseTtlMs = 5 * 60 * 1000) {
  if (typeof endTimeMs !== "number" || !Number.isFinite(endTimeMs)) return baseTtlMs;
  const ageMs = nowMs - endTimeMs;
  if (ageMs >= 30 * DAY_MS) return Math.max(baseTtlMs, DAY_MS);
  if (ageMs >= 7 * DAY_MS) return Math.max(baseTtlMs, 2 * 60 * 60 * 1000);
  if (ageMs >= DAY_MS) return Math.max(baseTtlMs, 30 * 60 * 1000);
  return baseTtlMs;
}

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
    const id =
      typeof sub.submissionId === "number"
        ? sub.submissionId
        : extractSubmissionId(sub.submissionUrl);
    if (id != null && (latestSubmissionId == null || id > latestSubmissionId))
      latestSubmissionId = id;
    if (
      typeof sub.timestampMs === "number" &&
      (latestTimestampMs == null || sub.timestampMs > latestTimestampMs)
    ) {
      latestTimestampMs = sub.timestampMs;
    }
  }
  return { latestSubmissionId, latestTimestampMs, hasPendingVerdict: false };
}

export function mergeSubmissions(freshSubmissions, cachedSubmissions) {
  const merged = [];
  const seen = new Set();
  const add = (sub) => {
    if (!sub) return;
    const id =
      typeof sub.submissionId === "number"
        ? sub.submissionId
        : extractSubmissionId(sub.submissionUrl);
    const key =
      id != null
        ? id
        : `ts:${sub.timestampMs}|${sub.taskScreenName}|${sub.status}|${sub.score}|${sub.submissionUrl || ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(id != null && sub.submissionId == null ? { ...sub, submissionId: id } : sub);
  };
  for (const sub of freshSubmissions || []) add(sub);
  for (const sub of cachedSubmissions || []) add(sub);
  merged.sort((a, b) =>
    b.timestampMs !== a.timestampMs
      ? b.timestampMs - a.timestampMs
      : (b.submissionId || 0) - (a.submissionId || 0)
  );
  return merged;
}

function parseRetryAfterMs(resp) {
  const s = Number.parseFloat(resp?.headers?.get?.("Retry-After") || "");
  return Number.isFinite(s) && s > 0 ? Math.min(10_000, Math.round(s * 1000)) : 0;
}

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
      inFlight += 1;
      waiters.shift()();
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
        await new Promise((r) => waiters.push(r));
        if (cooldownPromise) {
          inFlight = Math.max(0, inFlight - 1);
          await cooldownPromise;
          wakeWaiters();
          continue;
        }
      }
      let aborted = false;
      try {
        if (intervalMs > 0) {
          const now = nowImpl();
          const scheduledAt = Math.max(now, nextDispatchMs);
          nextDispatchMs = scheduledAt + intervalMs;
          const waitMs = scheduledAt - now;
          if (waitMs > 0) {
            await sleepImpl(waitMs);
            if (cooldownPromise) aborted = true;
          }
        }
        if (aborted) continue;
        return await fn(rateLimitEpoch);
      } finally {
        inFlight = Math.max(0, inFlight - 1);
        wakeWaiters();
      }
    }
  }

  function onSuccess(epoch) {
    if (cooldownPromise || epoch !== rateLimitEpoch) return;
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
    const delayMs = Math.max(
      Math.round(baseBackoffMs * 2 ** attempt * (0.85 + 0.3 * randomImpl())),
      parseRetryAfterMs(resp)
    );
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

  return { run, onSuccess, onRateLimit, getLimit: () => limit };
}

function compactContestSubs(contestId, subs) {
  const prefix = `/contests/${contestId}/submissions/`;
  return (Array.isArray(subs) ? subs : []).map((s) =>
    s?.submissionId != null && s.submissionUrl === `${prefix}${s.submissionId}`
      ? {
          submissionId: s.submissionId,
          timestampMs: s.timestampMs,
          taskScreenName: s.taskScreenName,
          score: s.score,
          status: s.status,
        }
      : s
  );
}

function hydrateContestSubs(contestId, subs) {
  const prefix = `/contests/${contestId}/submissions/`;
  return subs.map((s) =>
    s && s.submissionId != null && s.submissionUrl === undefined
      ? { ...s, submissionUrl: `${prefix}${s.submissionId}` }
      : s
  );
}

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
  maxConcurrency = 3,
  minConcurrency = 1,
  minRequestIntervalMs = 250,
  maxPagesPerUser = 10,
  rateLimitBackoffMs = 1000,
  maxRateLimitRetries = 3,
  upsolveCacheTtlMs = 5 * 60 * 1000,
  profileCacheTtlMs = DAY_MS,
  maxCachedContests = 30,
  maxCachedProfiles = 150,
} = {}) {
  const kv = createKvStore({ chromeStorage: null, localStorageImpl });
  const profileInFlight = new Map();
  const contestCacheMemory = new Map();
  const dirtyContests = new Set();
  let activityMemory = null;
  let activityDirty = false;

  const contestLru = createLruStore({
    kvStore: kv,
    indexKey: UPSOLVE_INDEX_KEY,
    keyForId: (id) => `${UPSOLVE_PREFIX}${id}`,
    maxEntries: maxCachedContests,
    onEvict: (id) => contestCacheMemory.delete(id),
  });

  const profileLru = createLruStore({
    kvStore: kv,
    indexKey: PROFILE_INDEX_KEY,
    keyForId: (lower) => `${PROFILE_PREFIX}${lower}`,
    maxEntries: maxCachedProfiles,
  });

  const limiter = createAdaptiveLimiter({
    maxConcurrency,
    minConcurrency,
    minRequestIntervalMs,
    baseBackoffMs: rateLimitBackoffMs,
    sleepImpl,
    nowImpl,
    randomImpl,
  });

  const tasksCacheKey = (contestId) => `au_tasks_status_v2_${contestId}`;

  function readTasksStatusCacheEntry(contestId) {
    if (!sessionStorageImpl) return null;
    try {
      const parsed = JSON.parse(sessionStorageImpl.getItem(tasksCacheKey(contestId)) || "null");
      if (!parsed?.statuses || typeof parsed.statuses !== "object") return null;
      return {
        statuses: parsed.statuses,
        submissions: Array.isArray(parsed.submissions) ? parsed.submissions : null,
      };
    } catch {
      return null;
    }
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
        tasksCacheKey(contestId),
        JSON.stringify({ savedAt: nowImpl(), statuses, submissions: compactSubs })
      );
    } catch {}
  }

  function loadContestStore(contestId) {
    if (contestCacheMemory.has(contestId)) return contestCacheMemory.get(contestId);
    const parsed = kv.getSync(`${UPSOLVE_PREFIX}${contestId}`);
    const store = parsed?.users && typeof parsed.users === "object" ? parsed : { users: {} };
    contestCacheMemory.set(contestId, store);
    return store;
  }

  function readContestUserUpsolvesCache(
    contestId,
    targetUsers,
    { forceStale = false, endTimeMs = null } = {}
  ) {
    const store = loadContestStore(contestId);
    const now = nowImpl();
    const effectiveTtl = getAdaptiveUpsolveTtlMs(endTimeMs, now, upsolveCacheTtlMs);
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
        !forceStale && typeof raw.savedAt === "number" && now - raw.savedAt <= effectiveTtl;
      entries.set(key, {
        username: raw.username || username,
        savedAt: raw.savedAt,
        userRatingClass: raw.userRatingClass || null,
        submissions: hydrateContestSubs(contestId, raw.submissions),
        isFresh,
      });
      (isFresh ? freshUsers : staleUsers).push(username);
    }

    return { entries, freshUsers, staleUsers, missingUsers };
  }

  function writeContestUserUpsolveCache(
    contestId,
    username,
    { submissions, userRatingClass },
    { deferPersist = false } = {}
  ) {
    const store = loadContestStore(contestId);
    store.users[username.toLowerCase()] = {
      username,
      savedAt: nowImpl(),
      userRatingClass: userRatingClass || null,
      submissions: compactContestSubs(contestId, submissions),
    };
    if (deferPersist) {
      dirtyContests.add(contestId);
    } else {
      dirtyContests.delete(contestId);
      contestLru.writeSync(contestId, store);
    }
  }

  function readUpsolveActivity() {
    if (activityMemory) return activityMemory;
    const parsed = kv.getSync(UPSOLVE_ACTIVITY_KEY);
    activityMemory = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    return activityMemory;
  }

  function recordUpsolveActivity(
    username,
    contestId,
    hasAnyActivity,
    { deferPersist = false } = {}
  ) {
    if (!hasAnyActivity || !username || !contestId) return;
    const stats = readUpsolveActivity();
    const key = username.toLowerCase();
    const prev = Array.isArray(stats[key]?.hitContests) ? stats[key].hitContests : [];
    const next = prev.filter((id) => id !== contestId);
    next.push(contestId);
    if (next.length > 10) next.splice(0, next.length - 10);
    stats[key] = { hitContests: next, lastHitAt: nowImpl() };

    const keys = Object.keys(stats);
    if (keys.length > 300) {
      keys.sort((a, b) => (stats[a]?.lastHitAt || 0) - (stats[b]?.lastHitAt || 0));
      for (let i = 0; i < keys.length - 300; i++) delete stats[keys[i]];
    }
    if (deferPersist) {
      activityDirty = true;
    } else {
      activityDirty = false;
      kv.setSync(UPSOLVE_ACTIVITY_KEY, stats);
    }
  }

  function flushContestCache(contestId = null) {
    const targets = contestId
      ? dirtyContests.has(contestId)
        ? [contestId]
        : []
      : Array.from(dirtyContests);
    for (const id of targets) {
      dirtyContests.delete(id);
      const store = contestCacheMemory.get(id);
      if (store) contestLru.writeSync(id, store);
    }
    if (activityDirty && activityMemory) {
      activityDirty = false;
      kv.setSync(UPSOLVE_ACTIVITY_KEY, activityMemory);
    }
  }

  function readCachedUserProfile(username) {
    const key = `${PROFILE_PREFIX}${username.toLowerCase()}`;
    const parsed = kv.getSync(key);
    if (!parsed) return null;
    if (nowImpl() - parsed.savedAt > profileCacheTtlMs) {
      kv.removeSync(key);
      return null;
    }
    return parsed.profile || null;
  }

  async function fetchWithRetry(url) {
    let resp = null;
    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      let cooldown = null;
      let transient = false;
      resp = await limiter.run(async (epoch) => {
        let r;
        try {
          r = await fetchImpl(url, { credentials: "same-origin" });
        } catch {
          transient = true;
          return { ok: false, status: 0, text: async () => "" };
        }
        if (r.status === 429 && attempt < maxRateLimitRetries)
          cooldown = limiter.onRateLimit(attempt, r);
        else if (TRANSIENT_STATUSES.has(r.status)) transient = true;
        else if (r.ok) limiter.onSuccess(epoch);
        return r;
      });
      if ((resp.status !== 429 && !transient) || attempt >= maxRateLimitRetries) return resp;
      if (cooldown) await cooldown;
      else {
        const delayMs = Math.max(
          Math.round(rateLimitBackoffMs * 2 ** attempt * (0.85 + 0.3 * randomImpl())),
          parseRetryAfterMs(resp)
        );
        await sleepImpl(delayMs);
      }
    }
    return resp;
  }

  async function paginateSubmissions({
    urlForPage,
    maxPages,
    endTimeMs = null,
    stopAtSubmissionId = null,
    stopAtTimestampMs = null,
    stopWhen = null,
  }) {
    const collected = [];
    let discoveredRatingClass = null;
    const incremental = stopAtSubmissionId != null || stopAtTimestampMs != null;
    let reachedWatermark = false;

    for (let page = 1; page <= maxPages; page++) {
      const resp = await fetchWithRetry(urlForPage(page));
      if (!resp.ok || (typeof resp.url === "string" && resp.url.includes("/login"))) {
        return {
          ok: false,
          partial: page > 1,
          submissions: collected,
          userRatingClass: discoveredRatingClass,
          incremental,
          reachedWatermark: false,
        };
      }
      const { submissions, hasNextPage, userRatingClass } = parseSubmissions(
        parseHtml(await resp.text()),
        {
          currentPage: page,
        }
      );
      if (userRatingClass && !discoveredRatingClass) discoveredRatingClass = userRatingClass;
      if (submissions.length === 0) break;

      let reachedContestPeriod = false;
      for (const sub of submissions) {
        const subId =
          typeof sub.submissionId === "number"
            ? sub.submissionId
            : extractSubmissionId(sub.submissionUrl);
        if (
          (stopAtSubmissionId != null && subId != null && subId <= stopAtSubmissionId) ||
          (stopAtSubmissionId == null &&
            stopAtTimestampMs != null &&
            typeof sub.timestampMs === "number" &&
            sub.timestampMs <= stopAtTimestampMs)
        ) {
          reachedWatermark = true;
          break;
        }
        if (endTimeMs == null || sub.timestampMs > endTimeMs) collected.push(sub);
        else reachedContestPeriod = true;
      }

      if (reachedWatermark || reachedContestPeriod || !hasNextPage || stopWhen?.(collected)) break;
    }

    return {
      ok: true,
      submissions: collected,
      userRatingClass: discoveredRatingClass,
      incremental,
      reachedWatermark,
    };
  }

  async function fetchContestOutOfContestSubmissions(
    contestId,
    targetUsers,
    endTimeMs,
    { onUserFetched, getUserWatermark } = {}
  ) {
    let nextIndex = 0;
    const encContest = encodeURIComponent(contestId);
    async function worker() {
      while (nextIndex < targetUsers.length) {
        const username = targetUsers[nextIndex++];
        try {
          const wm = getUserWatermark?.(username);
          const stop =
            wm && !wm.hasPendingVerdict
              ? {
                  stopAtSubmissionId: wm.latestSubmissionId ?? null,
                  stopAtTimestampMs: wm.latestTimestampMs ?? null,
                }
              : {};
          const encUser = encodeURIComponent(username);
          const res = await paginateSubmissions({
            urlForPage: (p) => `/contests/${encContest}/submissions?f.User=${encUser}&page=${p}`,
            maxPages: maxPagesPerUser,
            endTimeMs,
            ...stop,
          });
          if (onUserFetched && res.ok) onUserFetched(username, res);
        } catch {}
      }
    }
    await Promise.all(Array.from({ length: Math.min(maxConcurrency, targetUsers.length) }, worker));
  }

  async function fetchUserProfile(username) {
    const key = username.toLowerCase();
    const cached = readCachedUserProfile(username);
    if (cached) return cached;
    if (profileInFlight.has(key)) return profileInFlight.get(key);

    const request = (async () => {
      try {
        const resp = await fetchWithRetry(`/users/${encodeURIComponent(username)}`);
        if (!resp.ok) return null;
        const profile = parseUserProfile(parseHtml(await resp.text()), username);
        profileLru.writeSync(key, { savedAt: nowImpl(), profile });
        return profile;
      } catch {
        return null;
      }
    })();
    profileInFlight.set(key, request);
    return request;
  }

  async function fetchUserProfiles(usernames, { onProfileFetched } = {}) {
    if (!Array.isArray(usernames) || usernames.length === 0) return;
    let nextIndex = 0;
    const conc = Math.min(2, maxConcurrency, usernames.length);
    async function worker() {
      while (nextIndex < usernames.length) {
        const username = usernames[nextIndex++];
        const profile = await fetchUserProfile(username);
        if (profile && onProfileFetched) onProfileFetched(username, profile);
      }
    }
    await Promise.all(Array.from({ length: conc }, worker));
  }

  async function fetchMyContestSubmissions(
    contestId,
    { maxPages = 10, stopWhen, stopAtSubmissionId = null, stopAtTimestampMs = null } = {}
  ) {
    const encContest = encodeURIComponent(contestId);
    const res = await paginateSubmissions({
      urlForPage: (p) => `/contests/${encContest}/submissions/me?page=${p}`,
      maxPages,
      stopAtSubmissionId,
      stopAtTimestampMs,
      stopWhen,
    });
    return res.ok ? res.submissions : null;
  }

  return {
    readContestUserUpsolvesCache,
    writeContestUserUpsolveCache,
    flushContestCache,
    readUpsolveActivity,
    recordUpsolveActivity,
    readTasksStatusCacheEntry,
    readTasksStatusCache: (id) => readTasksStatusCacheEntry(id)?.statuses || null,
    writeTasksStatusCache,
    fetchContestOutOfContestSubmissions,
    fetchMyContestSubmissions,
    readCachedUserProfile,
    fetchUserProfile,
    fetchUserProfiles,
    getConcurrencyLimit: () => limiter.getLimit(),
  };
}
