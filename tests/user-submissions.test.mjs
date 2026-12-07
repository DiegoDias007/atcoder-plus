import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createProblemsClient } from "../src/atcoder/problems-client.js";
import {
  extractLanguages,
  extractStatuses,
  filterSubmissions,
  formatCodeSize,
  formatExecTime,
  formatScore,
  paginateSubmissions,
  resolveProblemTitle,
  sortSubmissions,
} from "../src/features/user-submissions/filter.js";

const SAMPLE_SUBMISSIONS = [
  {
    id: 103,
    epoch_second: 1700000300,
    problem_id: "abc350_f",
    contest_id: "abc350",
    language: "C++ 23 (gcc 12.2)",
    point: 525,
    length: 1764,
    result: "AC",
    execution_time: 99,
  },
  {
    id: 102,
    epoch_second: 1700000200,
    problem_id: "abc350_f",
    contest_id: "abc350",
    language: "C++ 23 (gcc 12.2)",
    point: 0,
    length: 1509,
    result: "WA",
    execution_time: 102,
  },
  {
    id: 101,
    epoch_second: 1700000100,
    problem_id: "abc349_a",
    contest_id: "abc349",
    language: "Python (CPython 3.11.4)",
    point: 100,
    length: 518,
    result: "TLE",
    execution_time: 2100,
  },
];

const SAMPLE_TITLES = {
  abc350_f: "F - Uninchet",
  abc349_a: "A - Inch",
};

describe("user-submissions filter, sort, and pagination", () => {
  it("extracts sorted unique languages and known-ordered statuses", () => {
    assert.deepEqual(extractLanguages(SAMPLE_SUBMISSIONS), [
      "C++ 23 (gcc 12.2)",
      "Python (CPython 3.11.4)",
    ]);
    assert.deepEqual(extractStatuses(SAMPLE_SUBMISSIONS), ["AC", "WA", "TLE"]);
  });

  it("filters by query (contest, problem_id, or title), language, and status", () => {
    assert.equal(
      filterSubmissions(SAMPLE_SUBMISSIONS, { query: "uninchet" }, SAMPLE_TITLES).length,
      2
    );
    assert.equal(
      filterSubmissions(SAMPLE_SUBMISSIONS, { query: "abc349" }, SAMPLE_TITLES).length,
      1
    );
    assert.equal(
      filterSubmissions(
        SAMPLE_SUBMISSIONS,
        { language: "C++ 23 (gcc 12.2)", status: "AC" },
        SAMPLE_TITLES
      ).length,
      1
    );
  });

  it("sorts by score, code size, exec time, and submission time", () => {
    const byScoreDesc = sortSubmissions(SAMPLE_SUBMISSIONS, {
      sortBy: "point",
      sortDir: "desc",
    });
    assert.deepEqual(
      byScoreDesc.map((s) => s.id),
      [103, 101, 102]
    );

    const byLenAsc = sortSubmissions(SAMPLE_SUBMISSIONS, {
      sortBy: "length",
      sortDir: "asc",
    });
    assert.deepEqual(
      byLenAsc.map((s) => s.id),
      [101, 102, 103]
    );

    const byExecDesc = sortSubmissions(SAMPLE_SUBMISSIONS, {
      sortBy: "execution_time",
      sortDir: "desc",
    });
    assert.deepEqual(
      byExecDesc.map((s) => s.id),
      [101, 102, 103]
    );
  });

  it("paginates and clamps out-of-range pages", () => {
    const p1 = paginateSubmissions(SAMPLE_SUBMISSIONS, 1, 2);
    assert.equal(p1.page, 1);
    assert.equal(p1.totalPages, 2);
    assert.equal(p1.hasPrev, false);
    assert.equal(p1.hasNext, true);
    assert.deepEqual(
      p1.items.map((s) => s.id),
      [103, 102]
    );

    const p99 = paginateSubmissions(SAMPLE_SUBMISSIONS, 99, 2);
    assert.equal(p99.page, 2);
    assert.equal(p99.hasPrev, true);
    assert.equal(p99.hasNext, false);
    assert.deepEqual(
      p99.items.map((s) => s.id),
      [101]
    );
  });

  it("formats score, code size, exec time, and problem titles", () => {
    assert.equal(formatScore(525), "525");
    assert.equal(formatScore(12.5), "12.5");
    assert.equal(formatCodeSize(1764), "1764 Byte");
    assert.equal(formatExecTime(99), "99 ms");
    assert.equal(formatExecTime(null), "-");
    assert.equal(resolveProblemTitle("abc350_f", SAMPLE_TITLES), "F - Uninchet");
    assert.equal(resolveProblemTitle("unknown_a", SAMPLE_TITLES), "unknown_a");
  });
});

describe("problems-client user submissions and problem titles", () => {
  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  }

  it("loads and caches problem titles from problems.json", async () => {
    let calls = 0;
    const storage = createMemoryStorage();
    const client = createProblemsClient({
      localStorageImpl: storage,
      pageDelayMs: 0,
      fetchJsonImpl: async () => {
        calls += 1;
        return {
          ok: true,
          status: 200,
          data: [
            { id: "abc350_f", title: "F - Uninchet" },
            { id: "abc349_a", name: "Inch" },
          ],
        };
      },
    });

    const first = await client.ensureProblemTitlesLoaded();
    assert.equal(first.ok, true);
    assert.equal(first.fromCache, false);
    assert.equal(first.titles.abc350_f, "F - Uninchet");
    assert.equal(first.titles.abc349_a, "Inch");

    const second = await client.ensureProblemTitlesLoaded();
    assert.equal(second.fromCache, true);
    assert.equal(calls, 1);
  });

  it("loads recent submissions via backward windows, refreshes incrementally, and loads older on demand", async () => {
    const urls = [];
    const storage = createMemoryStorage();
    const fixedNowMs = 1700001000 * 1000;
    const client = createProblemsClient({
      localStorageImpl: storage,
      pageDelayMs: 0,
      nowImpl: () => fixedNowMs,
      fetchJsonImpl: async (url) => {
        urls.push(url);
        if (urls.length === 1) {
          // First 30d window returns 2 recent submissions
          return {
            ok: true,
            status: 200,
            data: [SAMPLE_SUBMISSIONS[1], SAMPLE_SUBMISSIONS[0]],
          };
        }
        if (urls.length === 2) {
          // Incremental refresh returns no new items
          return {
            ok: true,
            status: 200,
            data: [SAMPLE_SUBMISSIONS[0]],
          };
        }
        // Load older window returns the oldest submission
        return {
          ok: true,
          status: 200,
          data: [SAMPLE_SUBMISSIONS[2]],
        };
      },
    });

    const first = await client.ensureRecentUserSubmissionsLoaded("tourist", { minCount: 2 });
    assert.equal(first.ok, true);
    assert.equal(first.fromCache, false);
    assert.equal(urls.length, 1);
    assert.deepEqual(
      first.record.submissions.map((s) => s.id),
      [103, 102]
    );
    assert.ok(first.record.oldestLoadedSecond > 0);

    const cached = await client.ensureRecentUserSubmissionsLoaded("tourist", { minCount: 2 });
    assert.equal(cached.fromCache, true);
    assert.equal(urls.length, 1);

    const refreshed = await client.ensureRecentUserSubmissionsLoaded("tourist", {
      minCount: 2,
      forceRefresh: true,
    });
    assert.equal(refreshed.ok, true);
    assert.equal(urls.length, 2);
    assert.match(urls[1], /from_second=1699999700/);

    const older = await client.loadOlderUserSubmissions("tourist", { targetAdditional: 1 });
    assert.equal(older.ok, true);
    assert.equal(urls.length, 3);
    assert.deepEqual(
      older.record.submissions.map((s) => s.id),
      [103, 102, 101]
    );
  });
});
