import assert from "node:assert/strict";
import test from "node:test";
import {
  computeSubmissionWatermark,
  createAtCoderClient,
  getAdaptiveUpsolveTtlMs,
  mergeSubmissions,
} from "../src/atcoder/client.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    hasKey: (key) => store.has(key),
  };
}

test("AtCoder client caches contest upsolves per user in localStorage with TTL, SWR forceStale, and LRU eviction", () => {
  const local = createMemoryStorage();
  let now = 1_000_000;

  const client = createAtCoderClient({
    localStorageImpl: local,
    nowImpl: () => now,
    upsolveCacheTtlMs: 60_000,
    maxCachedContests: 2,
  });

  const subs = [{ timestampMs: 2_000, taskScreenName: "abc400_c", score: 300, status: "AC" }];
  client.writeContestUserUpsolveCache("abc400", "friend2", {
    submissions: subs,
    userRatingClass: "user-cyan",
  });
  client.writeContestUserUpsolveCache("abc400", "DiegoDias007", {
    submissions: [],
    userRatingClass: null,
  });

  // Adding a new user ("alice") keeps existing users fresh and only marks "alice" missing
  const initial = client.readContestUserUpsolvesCache("abc400", [
    "diegodias007",
    "FRIEND2",
    "alice",
  ]);
  assert.deepEqual(initial.freshUsers, ["diegodias007", "FRIEND2"]);
  assert.deepEqual(initial.staleUsers, []);
  assert.deepEqual(initial.missingUsers, ["alice"]);
  assert.deepEqual(initial.entries.get("friend2").submissions, subs);
  assert.equal(initial.entries.get("friend2").userRatingClass, "user-cyan");

  // forceStale (e.g. page reload) still returns cached entries for immediate SWR paint
  const forced = client.readContestUserUpsolvesCache("abc400", ["friend2"], { forceStale: true });
  assert.deepEqual(forced.freshUsers, []);
  assert.deepEqual(forced.staleUsers, ["friend2"]);
  assert.deepEqual(forced.entries.get("friend2").submissions, subs);

  // Expired TTL moves entries from fresh to stale while keeping cached data for SWR
  now += 61_000;
  const expired = client.readContestUserUpsolvesCache("abc400", ["friend2"]);
  assert.deepEqual(expired.freshUsers, []);
  assert.deepEqual(expired.staleUsers, ["friend2"]);
  assert.deepEqual(expired.entries.get("friend2").submissions, subs);

  // Bounded LRU evicts oldest contest once maxCachedContests (2) is exceeded
  client.writeContestUserUpsolveCache("abc401", "friend2", {
    submissions: [],
    userRatingClass: null,
  });
  client.writeContestUserUpsolveCache("abc402", "friend2", {
    submissions: [],
    userRatingClass: null,
  });
  assert.equal(local.hasKey("au_upsolve_contest_v1_abc400"), false);
  assert.equal(local.hasKey("au_upsolve_contest_v1_abc401"), true);
  assert.equal(local.hasKey("au_upsolve_contest_v1_abc402"), true);
});

test("AtCoder client retries HTTP 429 once and stops pagination when contest period is reached", async () => {
  const endTimeMs = 1_000;
  let attemptsForPage1 = 0;
  let page2Fetched = false;
  let sleepCalls = 0;

  const client = createAtCoderClient({
    fetchImpl: async (url) => {
      if (url.includes("page=1")) {
        attemptsForPage1++;
        if (attemptsForPage1 === 1) {
          return { ok: false, status: 429, text: async () => "" };
        }
        return { ok: true, status: 200, text: async () => "page1" };
      }
      page2Fetched = true;
      return { ok: true, status: 200, text: async () => "page2" };
    },
    parseHtml: (html) => html,
    parseSubmissions: () => ({
      submissions: [
        { timestampMs: 1_500, taskScreenName: "abc400_c", score: 300, status: "AC" },
        { timestampMs: 900, taskScreenName: "abc400_a", score: 100, status: "AC" },
      ],
      hasNextPage: true,
      userRatingClass: "user-cyan",
    }),
    sleepImpl: async () => {
      sleepCalls++;
    },
  });

  const fetched = new Map();
  await client.fetchContestOutOfContestSubmissions("abc400", ["friend2"], endTimeMs, {
    onUserFetched(username, res) {
      fetched.set(username, res);
    },
  });

  assert.equal(attemptsForPage1, 2);
  assert.equal(sleepCalls, 1);
  assert.equal(page2Fetched, false);
  assert.equal(fetched.get("friend2").userRatingClass, "user-cyan");
  assert.equal(fetched.get("friend2").submissions.length, 1);
  assert.equal(fetched.get("friend2").submissions[0].taskScreenName, "abc400_c");
});

test("AtCoder client deduplicates and caches user profile fetches in localStorage", async () => {
  const local = createMemoryStorage();
  let fetchCount = 0;

  const client = createAtCoderClient({
    localStorageImpl: local,
    fetchImpl: async () => {
      fetchCount++;
      return { ok: true, status: 200, text: async () => "<profile>" };
    },
    parseHtml: (html) => html,
    parseUserProfile: () => ({
      ratingClass: "user-cyan",
      flagSrc: "/flag/BR.png",
      iconSrc: "/icon/cyan.png",
    }),
  });

  const [first, second] = await Promise.all([
    client.fetchUserProfile("friend2"),
    client.fetchUserProfile("FRIEND2"),
  ]);
  const third = await client.fetchUserProfile("friend2");

  assert.equal(fetchCount, 1);
  assert.deepEqual(first, {
    ratingClass: "user-cyan",
    flagSrc: "/flag/BR.png",
    iconSrc: "/icon/cyan.png",
  });
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
});

test("AtCoder client fetches /submissions/me pages and stops early when stopWhen is satisfied", async () => {
  const fetchedPages = [];
  const client = createAtCoderClient({
    minRequestIntervalMs: 0,
    fetchImpl: async (url) => {
      fetchedPages.push(url);
      return { ok: true, status: 200, url, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: (url) => {
      if (url.includes("page=1")) {
        return {
          submissions: [{ timestampMs: 2000, taskScreenName: "abc400_a", status: "AC" }],
          hasNextPage: true,
        };
      }
      return {
        submissions: [{ timestampMs: 1000, taskScreenName: "abc400_b", status: "AC" }],
        hasNextPage: true,
      };
    },
  });

  const subs = await client.fetchMyContestSubmissions("abc400", {
    stopWhen: (all) => all.length >= 2,
  });

  assert.equal(fetchedPages.length, 2);
  assert.equal(subs.length, 2);
});

test("AtCoder client returns null from fetchMyContestSubmissions when redirected to login", async () => {
  const client = createAtCoderClient({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: "https://atcoder.jp/login?continue=...",
      text: async () => "<html>login</html>",
    }),
  });

  const subs = await client.fetchMyContestSubmissions("abc400");
  assert.equal(subs, null);
});

test("AtCoder client stops delta pagination at cached submission watermark and merges cleanly", async () => {
  const endTimeMs = 1_000;
  const fetchedPages = [];

  const cachedSubs = [
    {
      submissionId: 200,
      timestampMs: 2_000,
      taskScreenName: "abc400_c",
      score: 300,
      status: "AC",
      submissionUrl: "/contests/abc400/submissions/200",
    },
  ];
  const watermark = computeSubmissionWatermark(cachedSubs);
  assert.deepEqual(watermark, {
    latestSubmissionId: 200,
    latestTimestampMs: 2_000,
    hasPendingVerdict: false,
  });

  const client = createAtCoderClient({
    fetchImpl: async (url) => {
      fetchedPages.push(url);
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: () => ({
      submissions: [
        {
          submissionId: 201,
          timestampMs: 2_500,
          taskScreenName: "abc400_d",
          score: 400,
          status: "AC",
          submissionUrl: "/contests/abc400/submissions/201",
        },
        {
          submissionId: 200,
          timestampMs: 2_000,
          taskScreenName: "abc400_c",
          score: 300,
          status: "AC",
          submissionUrl: "/contests/abc400/submissions/200",
        },
      ],
      hasNextPage: true,
      userRatingClass: "user-cyan",
    }),
  });

  let merged = null;
  await client.fetchContestOutOfContestSubmissions("abc400", ["friend2"], endTimeMs, {
    getUserWatermark: () => watermark,
    onUserFetched(_username, res) {
      assert.equal(res.incremental, true);
      assert.equal(res.reachedWatermark, true);
      assert.equal(res.submissions.length, 1);
      merged = mergeSubmissions(res.submissions, cachedSubs);
    },
  });

  assert.equal(fetchedPages.length, 1);
  assert.deepEqual(
    merged.map((s) => s.submissionId),
    [201, 200]
  );
});

test("computeSubmissionWatermark disables incremental stop when cached submissions include WJ/WR", async () => {
  const watermark = computeSubmissionWatermark([
    { submissionId: 301, timestampMs: 3_000, taskScreenName: "abc400_e", score: 0, status: "WJ" },
    { submissionId: 300, timestampMs: 2_000, taskScreenName: "abc400_c", score: 300, status: "AC" },
  ]);
  assert.equal(watermark.hasPendingVerdict, true);
  assert.equal(watermark.latestSubmissionId, null);

  const fetchedPages = [];
  const client = createAtCoderClient({
    minRequestIntervalMs: 0,
    fetchImpl: async (url) => {
      fetchedPages.push(url);
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: (url) => ({
      submissions: url.includes("page=1")
        ? [
            {
              submissionId: 301,
              timestampMs: 3_000,
              taskScreenName: "abc400_e",
              score: 500,
              status: "AC",
            },
          ]
        : [
            {
              submissionId: 300,
              timestampMs: 2_000,
              taskScreenName: "abc400_c",
              score: 300,
              status: "AC",
            },
          ],
      hasNextPage: url.includes("page=1"),
      userRatingClass: null,
    }),
  });

  let result = null;
  await client.fetchContestOutOfContestSubmissions("abc400", ["friend2"], 1_000, {
    getUserWatermark: () => watermark,
    onUserFetched(_username, res) {
      result = res;
    },
  });

  assert.equal(fetchedPages.length, 2);
  assert.equal(result.incremental, false);
  assert.equal(result.submissions.length, 2);
});

test("AtCoder client records upsolve activity per user with deduplicated contest history", () => {
  const local = createMemoryStorage();
  let now = 5_000;
  const client = createAtCoderClient({ localStorageImpl: local, nowImpl: () => now });

  client.recordUpsolveActivity("friend2", "abc400", true);
  now += 1_000;
  client.recordUpsolveActivity("FRIEND2", "abc400", true);
  now += 1_000;
  client.recordUpsolveActivity("friend2", "abc401", true);
  client.recordUpsolveActivity("quiet", "abc401", false);

  const stats = client.readUpsolveActivity();
  assert.deepEqual(stats.friend2, { hitContests: ["abc400", "abc401"], lastHitAt: 7_000 });
  assert.equal(stats.quiet, undefined);
});

test("AtCoder client applies AIMD concurrency backoff across multiple 429s and recovers additively", async () => {
  const sleepDelays = [];
  let page1Attempts = 0;

  const client = createAtCoderClient({
    maxConcurrency: 4,
    minConcurrency: 1,
    minRequestIntervalMs: 0,
    rateLimitBackoffMs: 500,
    maxRateLimitRetries: 3,
    randomImpl: () => 0.5, // jitter = 1.0 exactly
    sleepImpl: async (ms) => {
      sleepDelays.push(ms);
    },
    fetchImpl: async (url) => {
      if (url.includes("f.User=bursty")) {
        page1Attempts++;
        if (page1Attempts <= 2) {
          return { ok: false, status: 429, text: async () => "" };
        }
      }
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: () => ({
      submissions: [
        {
          submissionId: 10,
          timestampMs: 2_000,
          taskScreenName: "abc400_a",
          score: 100,
          status: "AC",
        },
      ],
      hasNextPage: false,
      userRatingClass: null,
    }),
  });

  assert.equal(client.getConcurrencyLimit(), 4);

  // First user hits two consecutive 429s: 4 -> 2 (500ms) -> 1 (1000ms), then succeeds on attempt 3
  const fetched = new Map();
  await client.fetchContestOutOfContestSubmissions("abc400", ["bursty"], 1_000, {
    onUserFetched(username, res) {
      fetched.set(username, res);
    },
  });

  assert.equal(page1Attempts, 3);
  assert.deepEqual(sleepDelays, [500, 1000]);
  assert.equal(fetched.get("bursty").submissions.length, 1);
  assert.equal(client.getConcurrencyLimit(), 1);

  // Next clean requests should additively recover concurrency (need 1*2=2 successes to go 1->2;
  // bursty's final attempt already counted as 1 post-429 success, so 1 more takes it to 2)
  await client.fetchContestOutOfContestSubmissions("abc400", ["u1"], 1_000);
  assert.equal(client.getConcurrencyLimit(), 2);
});

test("AtCoder client paces concurrent request launches by minRequestIntervalMs", async () => {
  let now = 1_000;
  const timers = [];
  const dispatchTimes = [];
  const sleepDelays = [];

  const client = createAtCoderClient({
    maxConcurrency: 3,
    minRequestIntervalMs: 250,
    nowImpl: () => now,
    sleepImpl: (ms) => {
      sleepDelays.push(ms);
      return new Promise((resolve) => {
        timers.push({ at: now + ms, resolve });
        timers.sort((a, b) => a.at - b.at);
      });
    },
    fetchImpl: async (url) => {
      dispatchTimes.push(now);
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: () => ({ submissions: [], hasNextPage: false, userRatingClass: null }),
  });

  assert.equal(client.getConcurrencyLimit(), 3);

  const runPromise = client.fetchContestOutOfContestSubmissions("abc400", ["u1", "u2", "u3"], 500);
  await Promise.resolve();

  while (timers.length > 0) {
    const next = timers.shift();
    now = next.at;
    next.resolve();
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
  }
  await runPromise;

  assert.deepEqual(sleepDelays, [250, 500]);
  assert.deepEqual(dispatchTimes, [1_000, 1_250, 1_500]);
});

test("AtCoder client ignores pre-429 in-flight 200 responses so backoff is not undone prematurely", async () => {
  const resolvers = new Map();
  let releaseCooldown = null;
  let u1Attempts = 0;

  const client = createAtCoderClient({
    maxConcurrency: 3,
    minConcurrency: 1,
    minRequestIntervalMs: 0,
    rateLimitBackoffMs: 500,
    maxRateLimitRetries: 1,
    randomImpl: () => 0.5,
    sleepImpl: () =>
      new Promise((resolve) => {
        releaseCooldown = resolve;
      }),
    fetchImpl: (url) =>
      new Promise((resolve) => {
        if (url.includes("f.User=u1")) {
          u1Attempts++;
          if (u1Attempts === 1) {
            resolvers.set("u1_1", () => resolve({ ok: false, status: 429, text: async () => "" }));
          } else {
            resolvers.set("u1_2", () => resolve({ ok: true, status: 200, text: async () => url }));
          }
          return;
        }
        const key = url.includes("f.User=u2") ? "u2" : "u3";
        resolvers.set(key, () => resolve({ ok: true, status: 200, text: async () => url }));
      }),
    parseHtml: (html) => html,
    parseSubmissions: () => ({ submissions: [], hasNextPage: false, userRatingClass: null }),
  });

  const runPromise = client.fetchContestOutOfContestSubmissions("abc400", ["u1", "u2", "u3"], 500);
  await Promise.resolve();

  // All 3 requests are in flight under epoch 0. u1 hits 429 first: limit drops 3 -> 1.
  resolvers.get("u1_1")();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(client.getConcurrencyLimit(), 1);

  // Remaining pre-429 in-flight requests (u2, u3) finish with 200 during cooldown;
  // they must NOT bump limit back up from 1 -> 2.
  resolvers.get("u2")();
  resolvers.get("u3")();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(client.getConcurrencyLimit(), 1);

  // End cooldown and complete u1 retry (1 post-429 success; still needs 2 to recover)
  releaseCooldown();
  await new Promise((r) => setTimeout(r, 0));
  resolvers.get("u1_2")();
  await runPromise;

  assert.equal(client.getConcurrencyLimit(), 1);
});

test("computeSubmissionWatermark treats active judging progress (e.g. 12/45) as pending", () => {
  const wm = computeSubmissionWatermark([
    {
      submissionId: 401,
      timestampMs: 4_000,
      taskScreenName: "abc400_f",
      score: 0,
      status: "12/45",
    },
    { submissionId: 400, timestampMs: 3_000, taskScreenName: "abc400_e", score: 500, status: "AC" },
  ]);
  assert.equal(wm.hasPendingVerdict, true);
  assert.equal(wm.latestSubmissionId, null);
});

test("partial page failure on page 2+ does not invoke onUserFetched or return truncated /submissions/me", async () => {
  const client = createAtCoderClient({
    minRequestIntervalMs: 0,
    maxRateLimitRetries: 0,
    fetchImpl: async (url) => {
      if (url.includes("page=2")) {
        return { ok: false, status: 500, text: async () => "" };
      }
      return { ok: true, status: 200, url, text: async () => url };
    },
    parseHtml: (h) => h,
    parseSubmissions: () => ({
      submissions: [
        {
          submissionId: 100,
          timestampMs: 2_000,
          taskScreenName: "abc400_a",
          score: 100,
          status: "AC",
        },
      ],
      hasNextPage: true,
      userRatingClass: "user-cyan",
    }),
  });

  let calledOnUserFetched = false;
  await client.fetchContestOutOfContestSubmissions("abc400", ["friend2"], 1_000, {
    onUserFetched() {
      calledOnUserFetched = true;
    },
  });
  assert.equal(calledOnUserFetched, false, "partial page failure must not overwrite cached user");

  const mySubs = await client.fetchMyContestSubmissions("abc400");
  assert.equal(mySubs, null, "partial page failure on /submissions/me must return null");
});

test("fetchWithRetry retries transient 503 responses and fetchMyContestSubmissions stops at watermark", async () => {
  let attempts = 0;
  const fetchedUrls = [];
  const client = createAtCoderClient({
    minRequestIntervalMs: 0,
    rateLimitBackoffMs: 10,
    maxRateLimitRetries: 2,
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      attempts += 1;
      if (attempts === 1) {
        return { ok: false, status: 503, text: async () => "" };
      }
      return { ok: true, status: 200, url, text: async () => url };
    },
    parseHtml: (h) => h,
    parseSubmissions: () => ({
      submissions: [
        { submissionId: 502, timestampMs: 3_000, taskScreenName: "abc400_b", status: "AC" },
        { submissionId: 501, timestampMs: 2_000, taskScreenName: "abc400_a", status: "AC" },
      ],
      hasNextPage: true,
    }),
  });

  const subs = await client.fetchMyContestSubmissions("abc400", { stopAtSubmissionId: 501 });
  assert.equal(attempts, 2);
  assert.equal(fetchedUrls.length, 2);
  assert.deepEqual(
    subs.map((s) => s.submissionId),
    [502]
  );
});

test("AtCoder client bounds user profile cache with LRU eviction", async () => {
  const local = createMemoryStorage();
  const client = createAtCoderClient({
    localStorageImpl: local,
    minRequestIntervalMs: 0,
    maxCachedProfiles: 2,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => "<p>" }),
    parseHtml: (h) => h,
    parseUserProfile: () => ({ ratingClass: "user-green", flagSrc: null, iconSrc: null }),
  });

  await client.fetchUserProfile("alice");
  await client.fetchUserProfile("bob");
  await client.fetchUserProfile("charlie");

  assert.equal(local.hasKey("au_user_profile_v2_alice"), false);
  assert.equal(local.hasKey("au_user_profile_v2_bob"), true);
  assert.equal(local.hasKey("au_user_profile_v2_charlie"), true);
});

test("AtCoder client applies age-adaptive upsolve TTL and batches deferred writes", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 100 * DAY;
  assert.equal(getAdaptiveUpsolveTtlMs(now - 3600_000, now, 300_000), 300_000);
  assert.equal(getAdaptiveUpsolveTtlMs(now - 2 * DAY, now, 300_000), 30 * 60 * 1000);
  assert.equal(getAdaptiveUpsolveTtlMs(now - 10 * DAY, now, 300_000), 2 * 60 * 60 * 1000);
  assert.equal(getAdaptiveUpsolveTtlMs(now - 45 * DAY, now, 300_000), DAY);

  let sets = 0;
  const store = new Map();
  const local = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      sets += 1;
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
  };

  let cur = now;
  const client = createAtCoderClient({ localStorageImpl: local, nowImpl: () => cur });
  for (let i = 0; i < 10; i++) {
    client.writeContestUserUpsolveCache(
      "abc100",
      `u${i}`,
      {
        submissions: [
          {
            submissionId: 100 + i,
            timestampMs: now - 40 * DAY,
            taskScreenName: "abc100_a",
            score: 100,
            status: "AC",
            submissionUrl: `/contests/abc100/submissions/${100 + i}`,
          },
        ],
        userRatingClass: "user-cyan",
      },
      { deferPersist: true }
    );
    client.recordUpsolveActivity(`u${i}`, "abc100", true, { deferPersist: true });
  }
  assert.equal(sets, 0, "deferred writes must not hit localStorage before flush");
  client.flushContestCache("abc100");
  assert.equal(sets, 3, "flush persists contest store, LRU index, and activity once");

  // 12 hours later, a 45-day-old contest is still fresh under 24h adaptive TTL
  cur += 12 * 60 * 60 * 1000;
  const cached = client.readContestUserUpsolvesCache("abc100", ["u0"], {
    endTimeMs: now - 45 * DAY,
  });
  assert.deepEqual(cached.freshUsers, ["u0"]);
  assert.equal(
    cached.entries.get("u0").submissions[0].submissionUrl,
    "/contests/abc100/submissions/100"
  );

  // forceStale (F5 reload) still marks it stale for SWR
  const reloaded = client.readContestUserUpsolvesCache("abc100", ["u0"], {
    endTimeMs: now - 45 * DAY,
    forceStale: true,
  });
  assert.deepEqual(reloaded.staleUsers, ["u0"]);
});
