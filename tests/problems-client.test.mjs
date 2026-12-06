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
