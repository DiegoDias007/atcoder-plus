import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateUserUpsolves,
  buildTargetUsers,
  getRatingColorClass,
  prioritizeTargetUsers,
  sortUpsolveRows,
} from "../src/features/upsolve-standings/aggregate.js";

test("buildTargetUsers deduplicates case-insensitively and puts current user first", () => {
  const users = buildTargetUsers(
    ["friend3", "diegodias007", "friend4", "FRIEND3", "  "],
    "DiegoDias007"
  );
  assert.deepEqual(users, ["DiegoDias007", "friend3", "friend4"]);
});

test("prioritizeTargetUsers orders current user, cached active users, frequent/recent upsolvers, then original order", () => {
  const ordered = prioritizeTargetUsers(
    ["quiet1", "occasional", "frequent", "cachedActive", "DiegoDias007", "quiet2"],
    {
      currentUser: "DiegoDias007",
      cachedActiveUsers: new Set(["cachedactive"]),
      activityStats: {
        occasional: { hitContests: ["abc398"], lastHitAt: 2_000 },
        frequent: { hitContests: ["abc398", "abc399", "abc400"], lastHitAt: 1_500 },
      },
    }
  );

  assert.deepEqual(ordered, [
    "DiegoDias007",
    "cachedActive",
    "frequent",
    "occasional",
    "quiet1",
    "quiet2",
  ]);
});

test("aggregateUserUpsolves filters strictly after endTime and computes scores and wrong counts", () => {
  const endTimeMs = Date.parse("2026-04-12T22:40:00+09:00");
  const submissions = [
    // In-contest AC on A (should be ignored)
    {
      timestampMs: Date.parse("2026-04-12T21:05:00+09:00"),
      taskScreenName: "abc400_a",
      score: 100,
      status: "AC",
      submissionUrl: "/contests/abc400/submissions/1",
    },
    // Out-of-contest CE on D (should not count as wrong attempt)
    {
      timestampMs: Date.parse("2026-04-12T22:45:00+09:00"),
      taskScreenName: "abc400_d",
      score: 0,
      status: "CE",
      submissionUrl: "/contests/abc400/submissions/2",
    },
    // Out-of-contest WA on D before AC
    {
      timestampMs: Date.parse("2026-04-12T22:50:00+09:00"),
      taskScreenName: "abc400_d",
      score: 0,
      status: "WA",
      submissionUrl: "/contests/abc400/submissions/3",
    },
    // Out-of-contest TLE on D before AC
    {
      timestampMs: Date.parse("2026-04-12T22:55:00+09:00"),
      taskScreenName: "abc400_d",
      score: 0,
      status: "TLE",
      submissionUrl: "/contests/abc400/submissions/4",
    },
    // Out-of-contest AC on D
    {
      timestampMs: Date.parse("2026-04-12T23:00:00+09:00"),
      taskScreenName: "abc400_d",
      score: 400,
      status: "AC",
      submissionUrl: "/contests/abc400/submissions/5",
    },
    // Out-of-contest WA on D AFTER AC (should not add to wrongBeforeAc)
    {
      timestampMs: Date.parse("2026-04-12T23:10:00+09:00"),
      taskScreenName: "abc400_d",
      score: 0,
      status: "WA",
      submissionUrl: "/contests/abc400/submissions/6",
    },
    // Out-of-contest RE on E without AC
    {
      timestampMs: Date.parse("2026-04-12T23:15:00+09:00"),
      taskScreenName: "abc400_e",
      score: 0,
      status: "RE",
      submissionUrl: "/contests/abc400/submissions/7",
    },
  ];

  const allowed = new Set(["abc400_a", "abc400_d", "abc400_e"]);
  const agg = aggregateUserUpsolves("friend6", submissions, endTimeMs, allowed);

  assert.equal(agg.username, "friend6");
  assert.equal(agg.hasAnyActivity, true);
  assert.equal(agg.totalScore, 400);
  assert.equal(agg.solvedCount, 1);
  assert.equal(agg.totalWrong, 2);
  assert.equal(agg.taskResults.abc400_a, undefined);
  assert.deepEqual(agg.taskResults.abc400_d, {
    accepted: true,
    score: 400,
    wrongCount: 2,
    submissionUrl: "/contests/abc400/submissions/5",
  });
  assert.deepEqual(agg.taskResults.abc400_e, {
    accepted: false,
    score: 0,
    wrongCount: 1,
    submissionUrl: "/contests/abc400/submissions/7",
  });
});

test("aggregateUserUpsolves returns hasAnyActivity=false when only CE or in-contest submissions exist", () => {
  const endTimeMs = Date.parse("2026-04-12T22:40:00+09:00");
  const submissions = [
    {
      timestampMs: Date.parse("2026-04-12T22:00:00+09:00"),
      taskScreenName: "abc400_a",
      score: 100,
      status: "AC",
    },
    {
      timestampMs: Date.parse("2026-04-12T22:50:00+09:00"),
      taskScreenName: "abc400_b",
      score: 0,
      status: "CE",
    },
    {
      timestampMs: Date.parse("2026-04-12T22:55:00+09:00"),
      taskScreenName: "abc400_c",
      score: 0,
      status: "12/45",
    },
  ];

  const agg = aggregateUserUpsolves("friend5", submissions, endTimeMs, null);
  assert.equal(agg.hasAnyActivity, false);
  assert.equal(agg.totalScore, 0);
  assert.equal(agg.solvedCount, 0);
});

test("aggregateUserUpsolves keeps totalWrong at 0 when user only has unsolved attempts", () => {
  const endTimeMs = Date.parse("2026-04-12T22:40:00+09:00");
  const submissions = [
    {
      timestampMs: Date.parse("2026-04-12T22:50:00+09:00"),
      taskScreenName: "abc400_f",
      score: 0,
      status: "WA",
    },
    {
      timestampMs: Date.parse("2026-04-12T22:55:00+09:00"),
      taskScreenName: "abc400_f",
      score: 0,
      status: "TLE",
    },
  ];

  const agg = aggregateUserUpsolves("friend3", submissions, endTimeMs, null);
  assert.equal(agg.hasAnyActivity, true);
  assert.equal(agg.totalScore, 0);
  assert.equal(agg.solvedCount, 0);
  assert.equal(agg.totalWrong, 0);
  assert.equal(agg.taskResults.abc400_f.wrongCount, 2);
});

test("aggregateUserUpsolves links accepted task to the latest out-of-contest AC submission", () => {
  const endTimeMs = Date.parse("2026-04-12T22:40:00+09:00");
  const submissions = [
    {
      timestampMs: Date.parse("2026-04-12T22:50:00+09:00"),
      taskScreenName: "abc400_c",
      score: 300,
      status: "AC",
      submissionUrl: "/contests/abc400/submissions/100",
    },
    {
      timestampMs: Date.parse("2026-04-12T23:05:00+09:00"),
      taskScreenName: "abc400_c",
      score: 0,
      status: "WA",
      submissionUrl: "/contests/abc400/submissions/101",
    },
    {
      timestampMs: Date.parse("2026-04-12T23:20:00+09:00"),
      taskScreenName: "abc400_c",
      score: 300,
      status: "AC",
      submissionUrl: "/contests/abc400/submissions/102",
    },
  ];

  const agg = aggregateUserUpsolves("friend2", submissions, endTimeMs, null);
  assert.equal(agg.taskResults.abc400_c.accepted, true);
  assert.equal(agg.taskResults.abc400_c.score, 300);
  assert.equal(agg.taskResults.abc400_c.wrongCount, 0);
  assert.equal(agg.taskResults.abc400_c.submissionUrl, "/contests/abc400/submissions/102");
});

test("sortUpsolveRows orders by solvedCount desc, totalScore desc, totalWrong asc, username asc", () => {
  const sorted = sortUpsolveRows([
    { username: "friend6", totalScore: 0, solvedCount: 0, totalWrong: 1 },
    { username: "DiegoDias007", totalScore: 600, solvedCount: 1, totalWrong: 0 },
    { username: "friend2", totalScore: 500, solvedCount: 2, totalWrong: 0 },
    { username: "friend7", totalScore: 600, solvedCount: 3, totalWrong: 2 },
    { username: "alice", totalScore: 600, solvedCount: 3, totalWrong: 0 },
    { username: "bob", totalScore: 700, solvedCount: 2, totalWrong: 0 },
  ]);

  assert.deepEqual(
    sorted.map((r) => r.username),
    ["alice", "friend7", "bob", "friend2", "DiegoDias007", "friend6"]
  );
});

test("getRatingColorClass maps AtCoder rating tiers correctly", () => {
  assert.equal(getRatingColorClass(0), "user-unrated");
  assert.equal(getRatingColorClass(399), "user-gray");
  assert.equal(getRatingColorClass(799), "user-brown");
  assert.equal(getRatingColorClass(1199), "user-green");
  assert.equal(getRatingColorClass(1599), "user-cyan");
  assert.equal(getRatingColorClass(1999), "user-blue");
  assert.equal(getRatingColorClass(2399), "user-yellow");
  assert.equal(getRatingColorClass(2799), "user-orange");
  assert.equal(getRatingColorClass(2800), "user-red");
});
