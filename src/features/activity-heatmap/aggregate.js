import { formatLocalDateKey } from "../../atcoder/problems-client.js";

export const LAST_YEAR_SELECTION = "last-year";
export const MIN_SELECTABLE_YEAR = 2012;

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const ONE_DAY_SEC = 24 * 60 * 60;

function toLocalMidnight(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/**
 * Return selectable calendar years in descending order down to AtCoder's launch year.
 */
export function getSelectableYears(nowDate = new Date()) {
  const currentYear = nowDate.getFullYear();
  const years = [];
  for (let year = currentYear; year >= MIN_SELECTABLE_YEAR; year--) {
    years.push(year);
  }
  return years;
}

/**
 * Map a daily unique solved count to a 5-level heatmap intensity bucket (0..4).
 */
export function getActivityLevel(count) {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

/**
 * Compute display date bounds and Unix-second fetch bounds for `"last-year"`
 * or a specific calendar year (e.g., `2025`).
 */
export function getWindowBounds(selection = LAST_YEAR_SELECTION, nowDate = new Date()) {
  const today = toLocalMidnight(nowDate);
  const nowSec = Math.floor(nowDate.getTime() / 1000);

  if (selection === LAST_YEAR_SELECTION) {
    const startDate = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate());
    const endDate = today;
    return {
      selection: LAST_YEAR_SELECTION,
      startDate,
      endDate,
      fetchStartSec: Math.max(0, Math.floor(startDate.getTime() / 1000) - ONE_DAY_SEC),
      fetchEndSec: nowSec + 1,
    };
  }

  const year = Number.parseInt(String(selection), 10);
  const safeYear = Number.isFinite(year) ? year : today.getFullYear();
  const startDate = new Date(safeYear, 0, 1);
  const endDate = new Date(safeYear, 11, 31);
  const nextYearStartSec = Math.floor(new Date(safeYear + 1, 0, 1).getTime() / 1000);

  return {
    selection: safeYear,
    startDate,
    endDate,
    fetchStartSec: Math.max(0, Math.floor(startDate.getTime() / 1000) - ONE_DAY_SEC),
    fetchEndSec: Math.min(nowSec + 1, nextYearStartSec + ONE_DAY_SEC),
  };
}

/**
 * Build a 7-row (Sun..Sat) calendar heatmap grid and non-overlapping month labels
 * for the selected window.
 */
export function buildHeatmapGrid(
  dailyProblems = {},
  selection = LAST_YEAR_SELECTION,
  nowDate = new Date()
) {
  const today = toLocalMidnight(nowDate);
  const { startDate, endDate } = getWindowBounds(selection, nowDate);

  // Align grid start to Sunday on or before startDate
  const gridStart = addDays(startDate, -startDate.getDay());
  // Align grid end to Saturday on or after endDate
  const gridEnd = addDays(endDate, 6 - endDate.getDay());

  const weeks = [];
  let cursor = gridStart;

  while (cursor <= gridEnd) {
    const days = [];
    for (let dow = 0; dow < 7; dow++) {
      const cellDate = addDays(cursor, dow);
      if (cellDate < startDate || cellDate > endDate) {
        days.push(null);
      } else {
        const dateKey = formatLocalDateKey(cellDate);
        const solvedList = Array.isArray(dailyProblems[dateKey]) ? dailyProblems[dateKey] : [];
        const isFuture = cellDate > today;
        const count = isFuture ? 0 : solvedList.length;
        days.push({
          dateKey,
          date: cellDate,
          count,
          level: isFuture ? 0 : getActivityLevel(count),
          isFuture,
        });
      }
    }
    weeks.push(days);
    cursor = addDays(cursor, 7);
  }

  // Place month labels cleanly without collisions
  const monthLabels = [];
  let lastLabelCol = -10;

  for (let col = 0; col < weeks.length; col++) {
    const days = weeks[col];
    let targetDate = null;

    if (col === 0) {
      targetDate = days.find((d) => d !== null)?.date || null;
      // If column 0 only has trailing days of a month and column 1 starts a new month,
      // skip column 0's label so it doesn't collide with column 1's label.
      if (targetDate && weeks.length > 1) {
        const nextWeekHasFirst = weeks[1].some((d) => d !== null && d.date.getDate() === 1);
        if (nextWeekHasFirst && targetDate.getDate() > 20) {
          targetDate = null;
        }
      }
    } else {
      const firstOfMonth = days.find((d) => d !== null && d.date.getDate() === 1);
      if (firstOfMonth) {
        targetDate = firstOfMonth.date;
      }
    }

    if (targetDate && col - lastLabelCol >= 3) {
      monthLabels.push({
        col,
        label: MONTH_NAMES[targetDate.getMonth()],
      });
      lastLabelCol = col;
    }
  }

  return {
    weeks,
    monthLabels,
    startDate,
    endDate,
  };
}

/**
 * Count unique accepted problems solved across `[startDate, endDate]` inclusive.
 */
export function countUniqueSolvedInDateRange(dailyProblems, startDate, endDate) {
  const safeDaily = dailyProblems || {};
  const unique = new Set();
  const start = toLocalMidnight(startDate);
  const end = toLocalMidnight(endDate);

  for (let d = start; d <= end; d = addDays(d, 1)) {
    const list = safeDaily[formatLocalDateKey(d)];
    if (!Array.isArray(list)) continue;
    for (const problemId of list) {
      if (typeof problemId === "string" && problemId) {
        unique.add(problemId);
      }
    }
  }

  return unique.size;
}

/**
 * Compute summary counters shown below the activity heatmap:
 * - solved for all time (from AtCoder Problems `ac_rank`)
 * - solved for the last year (or the selected calendar year)
 * - solved for the last month (last 30 days inclusive of today)
 */
export function computeActivityStats(
  dailyProblems = {},
  { allTimeSolved = null, selection = LAST_YEAR_SELECTION, nowDate = new Date() } = {}
) {
  const today = toLocalMidnight(nowDate);
  const lastYearStart = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate());
  const lastMonthStart = addDays(today, -30);

  const lastYearSolved = countUniqueSolvedInDateRange(dailyProblems, lastYearStart, today);
  const lastMonthSolved = countUniqueSolvedInDateRange(dailyProblems, lastMonthStart, today);

  let middleSolved = lastYearSolved;
  let middleLabel = "solved for the last year";

  if (selection !== LAST_YEAR_SELECTION) {
    const year = Number.parseInt(String(selection), 10);
    if (Number.isFinite(year)) {
      const yearEnd = year === today.getFullYear() ? today : new Date(year, 11, 31);
      middleSolved = countUniqueSolvedInDateRange(dailyProblems, new Date(year, 0, 1), yearEnd);
      middleLabel = `solved in ${year}`;
    }
  }

  return {
    allTimeSolved:
      typeof allTimeSolved === "number" && Number.isFinite(allTimeSolved) ? allTimeSolved : null,
    middleSolved,
    middleLabel,
    lastYearSolved,
    lastMonthSolved,
  };
}

/**
 * Format a tooltip date string like "Dec 6, 2026".
 */
export function formatTooltipDate(date) {
  return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

/**
 * Format the hover tooltip copy for a single heatmap day cell.
 */
export function formatCellTooltip(cell) {
  if (!cell) return "";
  const dateLabel = formatTooltipDate(cell.date);
  if (cell.isFuture) {
    return dateLabel;
  }
  if (cell.count === 0) {
    return `No problems solved on ${dateLabel}`;
  }
  const noun = cell.count === 1 ? "problem" : "problems";
  return `${cell.count} ${noun} solved on ${dateLabel}`;
}
