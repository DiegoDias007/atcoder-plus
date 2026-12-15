import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ACTIVITY_CACHE_TTL_MS,
  createProblemsClient,
  mergeRanges,
  subtractCoveredRanges,
} from "../src/atcoder/problems-client.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
    keys: () => Array.from(map.keys()),
  };
}

function utcDateKey(epochSec) {
  const d = new Date(epochSec * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

test("mergeRanges and subtractCoveredRanges handle overlaps, adjacencies, and gaps", () => {
  assert.deepEqual(
    mergeRanges([
      [100, 200],
      [200, 300],
      [150, 250],
      [400, 500],
    ]),
    [
      [100, 300],
      [400, 500],
    ]
  );

  assert.deepEqual(
    subtractCoveredRanges(50, 600, [
      [100, 300],
      [400, 500],
    ]),
    [
      [50, 100],
      [300, 400],
      [500, 600],
    ]
  );

  assert.deepEqual(subtractCoveredRanges(120, 280, [[100, 300]]), []);
});

test("problems client caches 12h TTL, deduplicates daily ACs, and fetches older years on demand", async () => {
  const storage = createMemoryStorage();
  let nowMs = Date.UTC(2026, 11, 6, 12, 0, 0); // 2026-12-06T12:00:00Z
  const nowSec = Math.floor(nowMs / 1000);
  const requests = [];

  const sub2026Day1 = Date.UTC(2026, 10, 10, 10, 0, 0) / 1000;
  const sub2026Day1Dup = Date.UTC(2026, 10, 10, 11, 0, 0) / 1000;
  const sub2026Day1Wa = Date.UTC(2026, 10, 10, 11, 30, 0) / 1000;
  const sub2024Day1 = Date.UTC(2024, 5, 15, 10, 0, 0) / 1000;

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    getTimezoneOffset: () => 0,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      requests.push(url);
      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, retryAfter: null, data: { count: 842, rank: 100 } };
      }
      if (url.includes("/user/submissions")) {
        const parsed = new URL(url);
        const fromSec = Number(parsed.searchParams.get("from_second"));
        const all = [
          { id: 1, epoch_second: sub2024Day1, problem_id: "abc350_a", result: "AC" },
          { id: 2, epoch_second: sub2026Day1, problem_id: "abc400_a", result: "AC" },
          { id: 3, epoch_second: sub2026Day1Dup, problem_id: "abc400_a", result: "AC" },
          { id: 4, epoch_second: sub2026Day1Wa, problem_id: "abc400_b", result: "WA" },
          { id: 5, epoch_second: sub2026Day1Wa + 60, problem_id: "abc400_b", result: "AC" },
        ];
        return {
          ok: true,
          status: 200,
          retryAfter: null,
          data: all.filter((s) => s.epoch_second >= fromSec),
        };
      }
      return { ok: false, status: 404, retryAfter: null, data: null };
    },
  });

  const lastYearStart = Date.UTC(2025, 11, 5, 0, 0, 0) / 1000;
  const first = await client.ensureRangeLoaded("tourist", {
    startSec: lastYearStart,
    endSec: nowSec + 1,
  });

  assert.equal(first.ok, true);
  assert.equal(first.fromCache, false);
  assert.equal(first.fetchedRequests, 2); // ac_rank + 1 submissions page
  assert.equal(first.record.allTimeSolved, 842);
  assert.deepEqual(first.record.dailyProblems["2026-11-10"], ["abc400_a", "abc400_b"]);
  assert.equal(first.record.dailyProblems["2024-06-15"], undefined);

  // Within 12h TTL (e.g. 6 hours later), reloading makes 0 requests
  nowMs += 6 * 60 * 60 * 1000;
  const cached = await client.ensureRangeLoaded("tourist", {
    startSec: lastYearStart,
    endSec: Math.floor(nowMs / 1000) + 1,
  });
  assert.equal(cached.fromCache, true);
  assert.equal(cached.fetchedRequests, 0);
  assert.equal(requests.length, 2);

  // Switching to 2024 fetches ONLY the 2024 submissions gap (does NOT re-fetch ac_rank while fresh)
  const y2024Start = Date.UTC(2023, 11, 31, 0, 0, 0) / 1000;
  const y2024End = Date.UTC(2025, 0, 2, 0, 0, 0) / 1000;
  const year2024 = await client.ensureRangeLoaded("tourist", {
    startSec: y2024Start,
    endSec: y2024End,
  });
  assert.equal(year2024.ok, true);
  assert.equal(year2024.fetchedRequests, 1);
  assert.deepEqual(year2024.record.dailyProblems["2024-06-15"], ["abc350_a"]);

  // After 12h TTL expires (advance another 7 hours -> total 13h), refresh fetches ac_rank + ONLY the delta tail
  nowMs += 7 * 60 * 60 * 1000;
  assert.ok(nowMs - first.record.savedAt > DEFAULT_ACTIVITY_CACHE_TTL_MS);
  const deltaStartRequests = requests.length;
  const refreshed = await client.ensureRangeLoaded("tourist", {
    startSec: lastYearStart,
    endSec: Math.floor(nowMs / 1000) + 1,
  });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.fetchedRequests, 2); // ac_rank + 1 delta submissions request
  const deltaSubUrl = requests[deltaStartRequests + 1];
  const deltaFromSec = Number(new URL(deltaSubUrl).searchParams.get("from_second"));
  assert.ok(
    deltaFromSec > lastYearStart + 300 * 86400,
    "delta should start near previous end, not 1 year ago"
  );
});

test("problems client paginates 500-item pages, retries 429, and handles same-second boundaries", async () => {
  const storage = createMemoryStorage();
  const baseEpoch = Date.UTC(2026, 5, 1, 0, 0, 0) / 1000;
  const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  let rateLimitedOnce = false;
  const seenFromSeconds = [];

  // Build 620 submissions across two pages, with two submissions sharing the exact 500th timestamp
  const dataset = [];
  for (let i = 0; i < 620; i++) {
    const epoch = i === 500 ? baseEpoch + 499 * 60 : baseEpoch + i * 60;
    dataset.push({
      id: 1000 + i,
      epoch_second: epoch,
      problem_id: `p_${i}`,
      result: "AC",
    });
  }

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    getTimezoneOffset: () => 0,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      if (url.includes("/user/ac_rank")) {
        return { ok: false, status: 404, retryAfter: null, data: null };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      seenFromSeconds.push(fromSec);
      if (!rateLimitedOnce) {
        rateLimitedOnce = true;
        return { ok: false, status: 429, retryAfter: "0.01", data: null };
      }
      const slice = dataset.filter((s) => s.epoch_second >= fromSec).slice(0, 500);
      return { ok: true, status: 200, retryAfter: null, data: slice };
    },
  });

  const res = await client.ensureRangeLoaded("heavy_user", {
    startSec: baseEpoch,
    endSec: baseEpoch + 700 * 60,
  });

  assert.equal(res.ok, true);
  assert.equal(res.record.allTimeSolved, 0); // 404 on ac_rank maps gracefully to 0
  const totalUnique = Object.values(res.record.dailyProblems).reduce(
    (sum, list) => sum + list.length,
    0
  );
  assert.equal(totalUnique, 620);
  assert.equal(seenFromSeconds.length, 3); // 1 rate-limited attempt + 2 successful pages
});

test("problems client enforces LRU eviction when maxCachedUsers is exceeded", async () => {
  const storage = createMemoryStorage();
  const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    getTimezoneOffset: () => 0,
    pageDelayMs: 0,
    maxCachedUsers: 2,
    fetchJsonImpl: async (url) => {
      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, retryAfter: null, data: { count: 10, rank: 1 } };
      }
      return { ok: true, status: 200, retryAfter: null, data: [] };
    },
  });

  for (const user of ["alice", "bob", "charlie"]) {
    await client.ensureRangeLoaded(user, { startSec: nowSec - 86400, endSec: nowSec + 1 });
  }

  assert.equal(client.readCachedActivity("alice"), null);
  assert.ok(client.readCachedActivity("bob"));
  assert.ok(client.readCachedActivity("charlie"));
});

test("unified store deduplicates concurrent profile feature fetches and serializes requests with pacing", async () => {
  const storage = createMemoryStorage();
  let nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);
  const yearAgo = nowSec - 365 * 86400;
  const twoYearsAgo = nowSec - 730 * 86400;

  let activeRequests = 0;
  let maxConcurrentRequests = 0;
  const dispatchTimes = [];
  const fetchedFromSeconds = [];

  const allSubs = [
    {
      id: 1,
      epoch_second: twoYearsAgo + 100,
      problem_id: "abc200_a",
      contest_id: "abc200",
      result: "AC",
    },
    {
      id: 2,
      epoch_second: yearAgo + 100,
      problem_id: "abc350_a",
      contest_id: "abc350",
      result: "AC",
    },
    {
      id: 3,
      epoch_second: nowSec - 3600,
      problem_id: "abc400_a",
      contest_id: "abc400",
      result: "AC",
    },
  ];

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    pageDelayMs: 1000,
    sleepImpl: async (ms) => {
      nowMs += ms;
    },
    toDateKey: utcDateKey,
    fetchJsonImpl: async (url) => {
      activeRequests += 1;
      maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests);
      dispatchTimes.push(nowMs);
      await Promise.resolve();
      activeRequests -= 1;

      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, data: { count: 3, rank: 10 } };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      fetchedFromSeconds.push(fromSec);
      return {
        ok: true,
        status: 200,
        data: allSubs.filter((s) => s.epoch_second >= fromSec),
      };
    },
  });

  // Launch Heatmap (last 1y) and Problem Ratings (all-time [0, now)) concurrently
  const [heatmapRes, ratingsRes] = await Promise.all([
    client.ensureRangeLoaded("tourist", { startSec: yearAgo, endSec: nowSec + 1 }),
    client.ensureAllTimeSolvedProblemsLoaded("tourist"),
  ]);

  assert.equal(heatmapRes.ok, true);
  assert.equal(ratingsRes.ok, true);
  assert.equal(maxConcurrentRequests, 1, "API requests must be strictly serialized");
  for (let i = 1; i < dispatchTimes.length; i++) {
    assert.ok(
      dispatchTimes[i] - dispatchTimes[i - 1] >= 1000,
      "consecutive API requests must respect pageDelayMs pacing"
    );
  }
  assert.deepEqual(ratingsRes.record.problemIds.sort(), ["abc200_a", "abc350_a", "abc400_a"]);

  // Opening Submissions tab right after makes 0 extra network requests!
  const beforeSubsCount = fetchedFromSeconds.length;
  const subsRes = await client.ensureRecentUserSubmissionsLoaded("tourist", { minCount: 25 });
  assert.equal(subsRes.fromCache, true);
  assert.equal(fetchedFromSeconds.length, beforeSubsCount);
  assert.deepEqual(
    subsRes.record.submissions.map((s) => s.id),
    [3, 2, 1]
  );
  assert.equal(subsRes.record.oldestLoadedSecond, 0);
});

test("0-submission user refreshes cleanly on forceRefresh and WJ submissions refresh from earliest pending", async () => {
  const storage = createMemoryStorage();
  let nowMs = 1_700_005_000 * 1000;
  let serverSubs = [];
  const requestedFrom = [];

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      requestedFrom.push(fromSec);
      return {
        ok: true,
        status: 200,
        data: serverSubs.filter((s) => s.epoch_second >= fromSec),
      };
    },
  });

  // Initial load for a brand-new 0-submission user
  const initial = await client.ensureRecentUserSubmissionsLoaded("newbie", { minCount: 25 });
  assert.equal(initial.ok, true);
  assert.equal(initial.record.submissions.length, 0);
  assert.equal(initial.record.oldestLoadedSecond, 0);

  // User makes two submissions: an older WJ and a newer AC
  const pendingEpoch = 1_700_005_000 + 100;
  const newerEpoch = pendingEpoch + 3600;
  nowMs = (newerEpoch + 60) * 1000;
  serverSubs = [
    { id: 10, epoch_second: pendingEpoch, problem_id: "abc400_a", result: "WJ" },
    { id: 11, epoch_second: newerEpoch, problem_id: "abc400_b", result: "AC" },
  ];

  // Clicking Refresh MUST fetch instead of sticking at 0 submissions
  const refreshed1 = await client.ensureRecentUserSubmissionsLoaded("newbie", {
    minCount: 25,
    forceRefresh: true,
  });
  assert.equal(refreshed1.ok, true);
  assert.equal(refreshed1.record.submissions.length, 2);

  // Now pending submission settles to AC; forceRefresh must reach back to pendingEpoch (>10min before newerEpoch)
  serverSubs = [
    { id: 10, epoch_second: pendingEpoch, problem_id: "abc400_a", result: "AC" },
    { id: 11, epoch_second: newerEpoch, problem_id: "abc400_b", result: "AC" },
  ];
  const refreshed2 = await client.ensureRecentUserSubmissionsLoaded("newbie", {
    minCount: 25,
    forceRefresh: true,
  });
  assert.equal(refreshed2.ok, true);
  assert.ok(requestedFrom[requestedFrom.length - 1] <= pendingEpoch);
  const sub10 = refreshed2.record.submissions.find((s) => s.id === 10);
  assert.equal(sub10.result, "AC");
});

test("page cap avoids marking uncovered holes as complete and loadOlder preserves savedAt", async () => {
  const storage = createMemoryStorage();
  let nowMs = 1_700_010_000 * 1000;
  const nowSec = Math.floor(nowMs / 1000);

  // Build 1100 submissions: 10 recent (last 30d), 1090 older (around 100 days ago)
  const oldBase = nowSec - 100 * 86400;
  const dataset = [];
  for (let i = 0; i < 1090; i++) {
    dataset.push({ id: 1 + i, epoch_second: oldBase + i * 10, problem_id: `p_${i}`, result: "AC" });
  }
  for (let i = 0; i < 10; i++) {
    dataset.push({
      id: 2000 + i,
      epoch_second: nowSec - 3600 + i * 10,
      problem_id: `r_${i}`,
      result: "AC",
    });
  }

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    pageDelayMs: 0,
    maxPagesPerGap: 1, // Force page cap after 1 page (500 items)
    fetchJsonImpl: async (url) => {
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      return {
        ok: true,
        status: 200,
        data: dataset.filter((s) => s.epoch_second >= fromSec).slice(0, 500),
      };
    },
  });

  // Load recent 30d (10 items -> completes in 1 page)
  const first = await client.ensureRecentUserSubmissionsLoaded("heavy", { minCount: 5 });
  assert.equal(first.ok, true);
  assert.equal(first.record.submissions.length, 10);
  const savedAtAfterHead = first.record.savedAt;
  const oldestAfterHead = first.record.oldestLoadedSecond;

  // Advance clock and load older -> hits maxPagesPerGap (1 page = 500 of 1090 older items)
  nowMs += 5 * 60 * 1000;
  const older = await client.loadOlderUserSubmissions("heavy", { targetAdditional: 25 });
  assert.equal(older.ok, false, "hitting maxPagesPerGap before gapEnd must not claim ok=true");
  assert.equal(older.record.complete, false);
  assert.equal(
    older.record.oldestLoadedSecond,
    oldestAfterHead,
    "oldestLoadedSecond must not skip across an uncovered hole"
  );
  assert.equal(
    older.record.savedAt,
    savedAtAfterHead,
    "loadOlderUserSubmissions must not advance head savedAt"
  );
});

test("preload hydrates compact user submissions from async chrome.storage.local", async () => {
  const backingMap = new Map();
  const mockChromeStorage = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) {
        if (backingMap.has(k)) out[k] = backingMap.get(k);
      }
      setTimeout(() => cb(out), 0);
    },
    set(items, cb) {
      for (const [k, v] of Object.entries(items)) {
        backingMap.set(k, v);
      }
      setTimeout(() => cb(), 0);
    },
    remove(keys, cb) {
      for (const k of keys) backingMap.delete(k);
      setTimeout(() => cb(), 0);
    },
  };

  const nowMs = 1_700_005_000 * 1000;
  const client1 = createProblemsClient({
    chromeStorage: mockChromeStorage,
    nowImpl: () => nowMs,
    pageDelayMs: 0,
    fetchJsonImpl: async () => ({
      ok: true,
      status: 200,
      data: [
        {
          id: 99,
          epoch_second: 1_700_004_000,
          problem_id: "abc400_c",
          contest_id: "abc400",
          language: "C++",
          point: 300,
          length: 500,
          result: "AC",
          execution_time: 12,
        },
      ],
    }),
  });

  await client1.preload("alice");
  await client1.ensureRecentUserSubmissionsLoaded("alice", { minCount: 1 });
  // Let async persist chain flush
  await new Promise((r) => setTimeout(r, 20));

  // New client instance (simulating page reload) hydrates synchronously after preload()
  let networkCalls = 0;
  const client2 = createProblemsClient({
    chromeStorage: mockChromeStorage,
    nowImpl: () => nowMs,
    pageDelayMs: 0,
    fetchJsonImpl: async () => {
      networkCalls += 1;
      return { ok: true, status: 200, data: [] };
    },
  });

  await client2.preload("alice");
  const cached = client2.readCachedUserSubmissions("alice");
  assert.ok(cached);
  assert.equal(cached.submissions.length, 1);
  assert.equal(cached.submissions[0].id, 99);
  assert.equal(cached.submissions[0].problem_id, "abc400_c");

  const res = await client2.ensureRecentUserSubmissionsLoaded("alice", { minCount: 1 });
  assert.equal(res.fromCache, true);
  assert.equal(networkCalls, 0);
});

test("problems client coalesces storage writes, compacts string tables, and handles ETag 304", async () => {
  const backing = new Map();
  let setCalls = 0;
  const mockChromeStorage = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) if (backing.has(k)) out[k] = backing.get(k);
      cb(out);
    },
    set(items, cb) {
      setCalls += 1;
      for (const [k, v] of Object.entries(items)) backing.set(k, v);
      cb();
    },
    remove(keys, cb) {
      for (const k of keys) backing.delete(k);
      cb();
    },
  };

  let nowMs = 1_700_010_000 * 1000;
  const dataset = Array.from({ length: 1200 }, (_, i) => ({
    id: 1 + i,
    epoch_second: 1_700_000_000 + i * 5,
    problem_id: `abc400_${"abcdef"[i % 6]}`,
    contest_id: "abc400",
    language: "C++ 23 (gcc 12.2)",
    point: i % 2 === 0 ? 300 : 0,
    length: 500,
    result: i % 2 === 0 ? "AC" : "WA",
    execution_time: 10,
  }));

  let modelsCalls = 0;
  const client = createProblemsClient({
    chromeStorage: mockChromeStorage,
    nowImpl: () => nowMs,
    pageDelayMs: 0,
    fetchJsonImpl: async (url, { ifNoneMatch } = {}) => {
      if (url.includes("problem-models.json")) {
        modelsCalls += 1;
        if (ifNoneMatch === '"m1"') {
          return { ok: true, status: 304, notModified: true, etag: '"m1"', data: null };
        }
        return { ok: true, status: 200, etag: '"m1"', data: { abc400_a: 100 } };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      return {
        ok: true,
        status: 200,
        data: dataset.filter((s) => s.epoch_second >= fromSec).slice(0, 500),
      };
    },
  });

  await client.preload("bob");
  const setsBefore = setCalls;
  await client.ensureAllTimeSolvedProblemsLoaded("bob");
  await new Promise((r) => setTimeout(r, 10));

  // 3 pages fetched, coalesced into 1 user write + 1 LRU index write
  assert.equal(setCalls - setsBefore, 2);
  const rawStored = backing.get("au_user_store_v2_bob");
  assert.equal(rawStored.langs.length, 1);
  assert.equal(rawStored.problems.length, 6);
  assert.equal(rawStored.submissions[0][3], 0, "implicit contest_id prefix should compact to 0");

  // ETag 304 refreshes models TTL without transferring payload
  const m1 = await client.ensureProblemModelsLoaded();
  assert.equal(m1.difficulties.abc400_a, 100);
  nowMs += 25 * 60 * 60 * 1000;
  const m2 = await client.ensureProblemModelsLoaded();
  assert.equal(modelsCalls, 2);
  assert.equal(m2.ok, true);
  assert.equal(m2.fromCache, true);
  assert.equal(m2.difficulties.abc400_a, 100);
});

test("heatmap and problem ratings recover backfilled submissions after a multi-day crawler stall", async () => {
  const storage = createMemoryStorage();
  const dec10 = Date.UTC(2026, 11, 10, 12, 0, 0) / 1000;
  const dec12 = Date.UTC(2026, 11, 12, 12, 0, 0) / 1000;
  const dec15 = Date.UTC(2026, 11, 15, 18, 0, 0) / 1000;
  const dec16 = Date.UTC(2026, 11, 16, 18, 0, 0) / 1000;
  const yearStart = Date.UTC(2025, 11, 15, 0, 0, 0) / 1000;

  let nowMs = dec15 * 1000;
  let serverSubs = [{ id: 1, epoch_second: dec10, problem_id: "abc487_a", result: "AC" }];

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, data: { count: serverSubs.length, rank: 100 } };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      return {
        ok: true,
        status: 200,
        data: serverSubs.filter((s) => s.epoch_second >= fromSec),
      };
    },
  });

  await client.ensureRangeLoaded("alice", { startSec: yearStart, endSec: dec15 + 1 });
  await client.ensureRangeLoaded("bob", { startSec: yearStart, endSec: dec15 + 1 });

  nowMs = dec16 * 1000;
  serverSubs = [
    { id: 1, epoch_second: dec10, problem_id: "abc487_a", result: "AC" },
    { id: 2, epoch_second: dec12, problem_id: "abc488_a", result: "AC" },
    { id: 3, epoch_second: dec16 - 300, problem_id: "abc489_a", result: "AC" },
  ];

  const heatmap = await client.ensureRangeLoaded("alice", {
    startSec: yearStart,
    endSec: dec16 + 1,
  });
  assert.equal(heatmap.ok, true);
  assert.deepEqual(heatmap.record.dailyProblems["2026-12-12"], ["abc488_a"]);
  assert.deepEqual(heatmap.record.dailyProblems["2026-12-16"], ["abc489_a"]);

  const subs = await client.ensureRecentUserSubmissionsLoaded("alice", { minCount: 25 });
  assert.deepEqual(
    subs.record.submissions.map((s) => s.problem_id),
    ["abc489_a", "abc488_a", "abc487_a"]
  );

  const ratings = await client.ensureAllTimeSolvedProblemsLoaded("bob");
  assert.equal(ratings.ok, true);
  assert.deepEqual(ratings.record.problemIds.sort(), ["abc487_a", "abc488_a", "abc489_a"]);
});

test("0-submission user recovers backfilled submissions dated before prior savedAt", async () => {
  const storage = createMemoryStorage();
  const dec12 = Date.UTC(2026, 11, 12, 12, 0, 0) / 1000;
  const dec15 = Date.UTC(2026, 11, 15, 18, 0, 0) / 1000;
  const dec16 = Date.UTC(2026, 11, 16, 18, 0, 0) / 1000;

  let nowMs = dec15 * 1000;
  let serverSubs = [];

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      return {
        ok: true,
        status: 200,
        data: serverSubs.filter((s) => s.epoch_second >= fromSec),
      };
    },
  });

  const initial = await client.ensureRecentUserSubmissionsLoaded("newbie", { minCount: 25 });
  assert.equal(initial.record.submissions.length, 0);

  nowMs = dec16 * 1000;
  serverSubs = [{ id: 10, epoch_second: dec12, problem_id: "abc488_a", result: "AC" }];

  const recovered = await client.ensureRecentUserSubmissionsLoaded("newbie", { minCount: 25 });
  assert.equal(recovered.ok, true);
  assert.deepEqual(
    recovered.record.submissions.map((s) => s.problem_id),
    ["abc488_a"]
  );
});

test("inactive veteran submissions refresh clamps to currentOldest instead of scanning from epoch 0", async () => {
  const storage = createMemoryStorage();
  const dec15 = Date.UTC(2026, 11, 15, 18, 0, 0) / 1000;
  const yearStart = Date.UTC(2025, 11, 15, 0, 0, 0) / 1000;
  const y2020 = Date.UTC(2020, 0, 1, 0, 0, 0) / 1000;
  const requestedFrom = [];

  const oldSubs = Array.from({ length: 600 }, (_, i) => ({
    id: 1 + i,
    epoch_second: y2020 + i * 60,
    problem_id: `abc150_${i}`,
    result: "AC",
  }));

  let nowMs = dec15 * 1000;
  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    pageDelayMs: 0,
    maxPagesPerGap: 1,
    fetchJsonImpl: async (url) => {
      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, data: { count: oldSubs.length, rank: 100 } };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      requestedFrom.push(fromSec);
      return {
        ok: true,
        status: 200,
        data: oldSubs.filter((s) => s.epoch_second >= fromSec).slice(0, 500),
      };
    },
  });

  await client.ensureRangeLoaded("veteran", { startSec: yearStart, endSec: dec15 + 1 });
  nowMs += 15 * 60 * 1000;
  await client.ensureRecentUserSubmissionsLoaded("veteran", { minCount: 25 });

  assert.equal(requestedFrom[1], yearStart);
});

test("aborted concurrent head refresh still lets sibling caller recover backfilled stall window", async () => {
  const storage = createMemoryStorage();
  const dec10 = Date.UTC(2026, 11, 10, 12, 0, 0) / 1000;
  const dec12 = Date.UTC(2026, 11, 12, 12, 0, 0) / 1000;
  const dec15 = Date.UTC(2026, 11, 15, 18, 0, 0) / 1000;
  const dec16 = Date.UTC(2026, 11, 16, 18, 0, 0) / 1000;
  const yearStart = Date.UTC(2025, 11, 15, 0, 0, 0) / 1000;

  let nowMs = dec15 * 1000;
  let serverSubs = [{ id: 1, epoch_second: dec10, problem_id: "abc487_a", result: "AC" }];
  const abortPrimary = new AbortController();
  let abortFirstDec16Head = false;

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    pageDelayMs: 0,
    fetchJsonImpl: async (url, { signal } = {}) => {
      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, data: { count: serverSubs.length, rank: 100 } };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      if (abortFirstDec16Head && fromSec === dec10 - 600) {
        abortFirstDec16Head = false;
        await Promise.resolve();
        abortPrimary.abort();
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      }
      return {
        ok: true,
        status: 200,
        data: serverSubs.filter((s) => s.epoch_second >= fromSec),
      };
    },
  });

  await client.ensureRangeLoaded("alice", { startSec: yearStart, endSec: dec15 + 1 });

  nowMs = dec16 * 1000;
  serverSubs = [
    { id: 1, epoch_second: dec10, problem_id: "abc487_a", result: "AC" },
    { id: 2, epoch_second: dec12, problem_id: "abc488_a", result: "AC" },
  ];
  abortFirstDec16Head = true;

  const primaryPromise = client
    .ensureRangeLoaded("alice", {
      startSec: yearStart,
      endSec: dec16 + 1,
      includeAllTime: false,
      signal: abortPrimary.signal,
    })
    .catch(() => null);
  const siblingPromise = client.ensureRecentUserSubmissionsLoaded("alice", { minCount: 1 });
  const [, sibling] = await Promise.all([primaryPromise, siblingPromise]);

  assert.equal(sibling.ok, true);
  assert.deepEqual(
    sibling.record.submissions.map((s) => s.problem_id),
    ["abc488_a", "abc487_a"]
  );
});

test("loading an older heatmap year with stale ac_rank does not mark recent submissions fresh", async () => {
  const storage = createMemoryStorage();
  const y2024Start = Date.UTC(2024, 0, 1, 0, 0, 0) / 1000;
  const dec10 = Date.UTC(2026, 11, 10, 12, 0, 0) / 1000;
  const dec12 = Date.UTC(2026, 11, 12, 12, 0, 0) / 1000;
  const dec15 = Date.UTC(2026, 11, 15, 18, 0, 0) / 1000;
  const yearStart = Date.UTC(2025, 11, 10, 0, 0, 0) / 1000;

  let nowMs = dec10 * 1000 + 3600 * 1000;
  const subs2024 = Array.from({ length: 500 }, (_, i) => ({
    id: 1 + i,
    epoch_second: y2024Start + i * 60_000,
    problem_id: `abc350_${i}`,
    result: "AC",
  }));
  let serverSubs = [
    ...subs2024,
    { id: 600, epoch_second: dec10, problem_id: "abc487_a", result: "AC" },
  ];

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    sleepImpl: async () => {},
    toDateKey: utcDateKey,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      if (url.includes("/user/ac_rank")) {
        return { ok: true, status: 200, data: { count: serverSubs.length, rank: 100 } };
      }
      const fromSec = Number(new URL(url).searchParams.get("from_second"));
      return {
        ok: true,
        status: 200,
        data: serverSubs.filter((s) => s.epoch_second >= fromSec).slice(0, 500),
      };
    },
  });

  await client.ensureRangeLoaded("alice", {
    startSec: yearStart,
    endSec: Math.floor(nowMs / 1000) + 1,
  });

  nowMs = dec15 * 1000;
  serverSubs = [
    ...serverSubs,
    { id: 601, epoch_second: dec12, problem_id: "abc488_a", result: "AC" },
  ];
  await client.ensureRangeLoaded("alice", {
    startSec: Date.UTC(2023, 11, 31, 0, 0, 0) / 1000,
    endSec: Date.UTC(2025, 0, 2, 0, 0, 0) / 1000,
    includeAllTime: true,
  });

  const subs = await client.ensureRecentUserSubmissionsLoaded("alice", { minCount: 2 });
  assert.equal(subs.fromCache, false);
  assert.equal(subs.record.submissions[0].problem_id, "abc488_a");
  assert.equal(subs.record.submissions[1].problem_id, "abc487_a");
});
