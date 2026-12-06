import assert from "node:assert/strict";
import test from "node:test";
import { createProblemsClient } from "../src/atcoder/problems-client.js";
import {
  buildProblemRatingsBuckets,
  clipDifficulty,
  computeYAxisTicks,
  floorToBucket,
  getAtCoderRatingTier,
} from "../src/features/problem-ratings/aggregate.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

test("clipDifficulty preserves >= 400 and maps < 400 to positive values", () => {
  assert.equal(clipDifficulty(1200.4), 1200);
  assert.equal(clipDifficulty(400), 400);
  assert.equal(clipDifficulty(0), Math.round(400 / Math.exp(1)));
  assert.ok(clipDifficulty(-800) > 0 && clipDifficulty(-800) < 400);
  assert.equal(clipDifficulty(null), null);
  assert.equal(clipDifficulty(Number.NaN), null);
});

test("floorToBucket floors to 100, preserves tier boundaries, and caps the tail", () => {
  assert.equal(floorToBucket(0), 0);
  assert.equal(floorToBucket(99), 0);
  assert.equal(floorToBucket(100), 100);
  assert.equal(floorToBucket(399), 300);
  assert.equal(floorToBucket(400), 400);
  assert.equal(floorToBucket(1299), 1200);
  assert.equal(floorToBucket(3599), 3500);
  assert.equal(floorToBucket(3600), 3600);
  assert.equal(floorToBucket(4200), 3600);
});

test("getAtCoderRatingTier maps ratings to all 8 AtCoder tiers", () => {
  assert.equal(getAtCoderRatingTier(0).name, "gray");
  assert.equal(getAtCoderRatingTier(300).name, "gray");
  assert.equal(getAtCoderRatingTier(400).name, "brown");
  assert.equal(getAtCoderRatingTier(800).name, "green");
  assert.equal(getAtCoderRatingTier(1200).name, "cyan");
  assert.equal(getAtCoderRatingTier(1600).name, "blue");
  assert.equal(getAtCoderRatingTier(2000).name, "yellow");
  assert.equal(getAtCoderRatingTier(2400).name, "orange");
  assert.equal(getAtCoderRatingTier(2800).name, "red");
  assert.equal(getAtCoderRatingTier(3500).name, "red");
});

test("computeYAxisTicks produces nice evenly spaced ticks covering maxCount", () => {
  const { ticks, top } = computeYAxisTicks(105);
  assert.equal(ticks[0], 0);
  assert.ok(top >= 105);
  assert.equal(ticks[ticks.length - 1], top);
});

test("buildProblemRatingsBuckets deduplicates, omits unrated, floors within tiers, and caps tail", () => {
  const problemIds = ["abc001_a", "abc001_a", "abc001_b", "abc001_c", "agc001_f", "unrated_1"];
  const difficulties = {
    abc001_a: 399, // -> 300 (gray)
    abc001_b: 860, // -> 800 (green)
    abc001_c: 1140, // -> 1100 (green)
    agc001_f: 3950, // -> 3600+ (red)
  };

  const result = buildProblemRatingsBuckets(problemIds, difficulties);
  assert.equal(result.totalRatedSolved, 4);
  assert.equal(result.maxCount, 1);
  assert.deepEqual(
    result.buckets.map((b) => [b.rating, b.label, b.rangeLabel, b.count, b.tier]),
    [
      [300, "300", "300-399", 1, "gray"],
      [800, "800", "800-899", 1, "green"],
      [1100, "1100", "1100-1199", 1, "green"],
      [3600, "3600+", "3600+", 1, "red"],
    ]
  );
});

test("problemsClient caches problem-models.json and paginates all-time solved incrementally", async () => {
  const nowMs = 1_700_000_000_000;
  const requests = [];
  const storage = createMemoryStorage();

  const client = createProblemsClient({
    localStorageImpl: storage,
    nowImpl: () => nowMs,
    pageDelayMs: 0,
    fetchJsonImpl: async (url) => {
      requests.push(url);
      if (url.includes("problem-models.json")) {
        return {
          ok: true,
          status: 200,
          data: {
            abc100_a: { difficulty: 100, slope: 0.1 },
            abc100_b: { difficulty: 1200 },
            abc100_c: { is_experimental: true },
          },
        };
      }
      if (url.includes("from_second=0")) {
        return {
          ok: true,
          status: 200,
          data: [
            { epoch_second: 1000, problem_id: "abc100_a", result: "AC" },
            { epoch_second: 2000, problem_id: "abc100_b", result: "WA" },
          ],
        };
      }
      return {
        ok: true,
        status: 200,
        data: [{ epoch_second: 3000, problem_id: "abc100_b", result: "AC" }],
      };
    },
  });

  const m1 = await client.ensureProblemModelsLoaded();
  assert.equal(m1.ok, true);
  assert.equal(m1.fromCache, false);
  assert.deepEqual(m1.difficulties, { abc100_a: 100, abc100_b: 1200 });

  const m2 = await client.ensureProblemModelsLoaded();
  assert.equal(m2.fromCache, true);

  const s1 = await client.ensureAllTimeSolvedProblemsLoaded("tourist");
  assert.equal(s1.ok, true);
  assert.equal(s1.fromCache, false);
  assert.deepEqual(s1.record.problemIds, ["abc100_a"]);

  // Fresh cache hit makes 0 requests
  const s2 = await client.ensureAllTimeSolvedProblemsLoaded("tourist");
  assert.equal(s2.fromCache, true);
  assert.equal(s2.fetchedRequests, 0);

  // Force refresh resumes incrementally from lastEpochSecond - 600 = 1400
  const s3 = await client.ensureAllTimeSolvedProblemsLoaded("tourist", { forceRefresh: true });
  assert.equal(s3.ok, true);
  assert.deepEqual(s3.record.problemIds.sort(), ["abc100_a", "abc100_b"]);
  assert.ok(requests[requests.length - 1].includes("from_second=1400"));
});
