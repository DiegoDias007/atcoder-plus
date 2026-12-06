import assert from "node:assert/strict";
import test from "node:test";
import {
  LAST_YEAR_SELECTION,
  buildHeatmapGrid,
  computeActivityStats,
  formatCellTooltip,
  getActivityLevel,
  getWindowBounds,
} from "../src/features/activity-heatmap/aggregate.js";
import { resolveProfileUsername } from "../src/features/activity-heatmap/index.js";

test("getActivityLevel buckets daily solve counts into 0..4 intensity levels", () => {
  assert.equal(getActivityLevel(0), 0);
  assert.equal(getActivityLevel(-1), 0);
  assert.equal(getActivityLevel(1), 1);
  assert.equal(getActivityLevel(2), 2);
  assert.equal(getActivityLevel(3), 2);
  assert.equal(getActivityLevel(4), 3);
  assert.equal(getActivityLevel(6), 3);
  assert.equal(getActivityLevel(7), 4);
  assert.equal(getActivityLevel(20), 4);
});

test("buildHeatmapGrid aligns weeks Sun..Sat, computes levels, and marks future days", () => {
  const nowDate = new Date(2026, 11, 6, 12, 0, 0); // Sun, Dec 6, 2026
  const dailyProblems = {
    "2026-12-06": ["abc400_a", "abc400_b", "abc400_c", "abc400_d"],
    "2026-11-20": ["abc399_a"],
    "2026-12-20": ["future_should_not_count"],
  };

  // Rolling last year view
  const rolling = buildHeatmapGrid(dailyProblems, LAST_YEAR_SELECTION, nowDate);
  const allRollingCells = rolling.weeks.flat().filter(Boolean);
  assert.equal(allRollingCells[0].dateKey, "2025-12-06");
  assert.equal(allRollingCells[allRollingCells.length - 1].dateKey, "2026-12-06");

  const todayCell = allRollingCells.find((c) => c.dateKey === "2026-12-06");
  assert.equal(todayCell.count, 4);
  assert.equal(todayCell.level, 3);
  assert.equal(todayCell.isFuture, false);

  // Month labels should have at least 3 columns spacing (no overlap)
  for (let i = 1; i < rolling.monthLabels.length; i++) {
    assert.ok(rolling.monthLabels[i].col - rolling.monthLabels[i - 1].col >= 3);
  }

  // Full calendar year 2026 marks dates after Dec 6 as future with 0 count
  const year2026 = buildHeatmapGrid(dailyProblems, 2026, nowDate);
  const cells2026 = year2026.weeks.flat().filter(Boolean);
  assert.equal(cells2026[0].dateKey, "2026-01-01");
  assert.equal(cells2026[cells2026.length - 1].dateKey, "2026-12-31");
  const dec20 = cells2026.find((c) => c.dateKey === "2026-12-20");
  assert.equal(dec20.isFuture, true);
  assert.equal(dec20.count, 0);
  assert.equal(dec20.level, 0);
});

test("computeActivityStats deduplicates unique problems across days and adapts middle label by year", () => {
  const nowDate = new Date(2026, 11, 6, 12, 0, 0); // Dec 6, 2026
  const dailyProblems = {
    "2024-03-10": ["abc300_a", "abc300_b"],
    "2026-01-15": ["abc390_a", "abc390_b"],
    "2026-11-20": ["abc390_a", "abc400_a"], // abc390_a repeated from Jan
    "2026-12-05": ["abc400_b"],
  };

  const rollingStats = computeActivityStats(dailyProblems, {
    allTimeSolved: 842,
    selection: LAST_YEAR_SELECTION,
    nowDate,
  });

  assert.equal(rollingStats.allTimeSolved, 842);
  // Unique in last year: abc390_a, abc390_b, abc400_a, abc400_b => 4
  assert.equal(rollingStats.lastYearSolved, 4);
  assert.equal(rollingStats.middleSolved, 4);
  assert.equal(rollingStats.middleLabel, "solved for the last year");
  // Unique in last 30 days (Nov 6 .. Dec 6): abc390_a, abc400_a, abc400_b => 3
  assert.equal(rollingStats.lastMonthSolved, 3);

  const year2024Stats = computeActivityStats(dailyProblems, {
    allTimeSolved: 842,
    selection: 2024,
    nowDate,
  });
  assert.equal(year2024Stats.middleSolved, 2);
  assert.equal(year2024Stats.middleLabel, "solved in 2024");
  assert.equal(year2024Stats.lastMonthSolved, 3);
});

test("getWindowBounds clamps current-year fetchEndSec to now", () => {
  const nowDate = new Date(2026, 5, 10, 12, 0, 0);
  const bounds2026 = getWindowBounds(2026, nowDate);
  assert.equal(bounds2026.fetchEndSec, Math.floor(nowDate.getTime() / 1000) + 1);

  const bounds2024 = getWindowBounds(2024, nowDate);
  assert.ok(bounds2024.fetchEndSec < Math.floor(nowDate.getTime() / 1000));
});

test("formatCellTooltip renders singular, plural, zero, and future dates cleanly", () => {
  const date = new Date(2026, 11, 6);
  assert.equal(
    formatCellTooltip({ date, count: 0, isFuture: false }),
    "No problems solved on Dec 6, 2026"
  );
  assert.equal(
    formatCellTooltip({ date, count: 1, isFuture: false }),
    "1 problem solved on Dec 6, 2026"
  );
  assert.equal(
    formatCellTooltip({ date, count: 5, isFuture: false }),
    "5 problems solved on Dec 6, 2026"
  );
  assert.equal(formatCellTooltip({ date, count: 0, isFuture: true }), "Dec 6, 2026");
});

test("resolveProfileUsername prefers canonical DOM casing over URL casing", () => {
  const fakeDoc = {
    getElementById: () => ({
      querySelectorAll: () => [{ textContent: "Friend1" }],
    }),
  };

  assert.equal(resolveProfileUsername(fakeDoc, "friend1"), "Friend1");
  assert.equal(resolveProfileUsername({}, "tourist"), "tourist");
});
