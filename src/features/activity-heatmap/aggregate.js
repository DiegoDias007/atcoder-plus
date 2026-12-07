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
const ONE_DAY_SEC = 86_400;

const toLocalMidnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, days) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

export function getSelectableYears(nowDate = new Date()) {
  const years = [];
  for (let y = nowDate.getFullYear(); y >= MIN_SELECTABLE_YEAR; y--) years.push(y);
  return years;
}

export function getActivityLevel(count) {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return count >= 3 ? 3 : count;
}

export function getWindowBounds(selection = LAST_YEAR_SELECTION, nowDate = new Date()) {
  const today = toLocalMidnight(nowDate);
  const nowSec = Math.floor(nowDate.getTime() / 1000);
  if (selection === LAST_YEAR_SELECTION) {
    const startDate = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate());
    return {
      selection: LAST_YEAR_SELECTION,
      startDate,
      endDate: today,
      fetchStartSec: Math.max(0, Math.floor(startDate.getTime() / 1000) - ONE_DAY_SEC),
      fetchEndSec: nowSec + 1,
    };
  }
  const parsed = Number.parseInt(String(selection), 10);
  const year = Number.isFinite(parsed) ? parsed : today.getFullYear();
  const startDate = new Date(year, 0, 1);
  const endDate = new Date(year, 11, 31);
  const nextYearStartSec = Math.floor(new Date(year + 1, 0, 1).getTime() / 1000);
  return {
    selection: year,
    startDate,
    endDate,
    fetchStartSec: Math.max(0, Math.floor(startDate.getTime() / 1000) - ONE_DAY_SEC),
    fetchEndSec: Math.min(nowSec + 1, nextYearStartSec + ONE_DAY_SEC),
  };
}

export function buildHeatmapGrid(
  dailyProblems = {},
  selection = LAST_YEAR_SELECTION,
  nowDate = new Date()
) {
  const today = toLocalMidnight(nowDate);
  const { startDate, endDate } = getWindowBounds(selection, nowDate);
  const gridStart = addDays(startDate, -startDate.getDay());
  const gridEnd = addDays(endDate, 6 - endDate.getDay());

  const weeks = [];
  for (let cursor = gridStart; cursor <= gridEnd; cursor = addDays(cursor, 7)) {
    const days = [];
    for (let dow = 0; dow < 7; dow++) {
      const cellDate = addDays(cursor, dow);
      if (cellDate < startDate || cellDate > endDate) {
        days.push(null);
      } else {
        const dateKey = formatLocalDateKey(cellDate);
        const isFuture = cellDate > today;
        const list = dailyProblems[dateKey];
        const count = isFuture || !Array.isArray(list) ? 0 : list.length;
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
  }

  const monthLabels = [];
  let lastLabelCol = -10;
  for (let col = 0; col < weeks.length; col++) {
    const days = weeks[col];
    let targetDate = null;
    if (col === 0) {
      targetDate = days.find((d) => d !== null)?.date || null;
      if (
        targetDate &&
        weeks.length > 1 &&
        targetDate.getDate() > 20 &&
        weeks[1].some((d) => d?.date.getDate() === 1)
      ) {
        targetDate = null;
      }
    } else {
      targetDate = days.find((d) => d?.date.getDate() === 1)?.date || null;
    }
    if (targetDate && col - lastLabelCol >= 3) {
      monthLabels.push({ col, label: MONTH_NAMES[targetDate.getMonth()] });
      lastLabelCol = col;
    }
  }

  return { weeks, monthLabels, startDate, endDate };
}

export function countUniqueSolvedInDateRange(dailyProblems, startDate, endDate) {
  const safeDaily = dailyProblems || {};
  const unique = new Set();
  const end = toLocalMidnight(endDate);
  for (let d = toLocalMidnight(startDate); d <= end; d = addDays(d, 1)) {
    const list = safeDaily[formatLocalDateKey(d)];
    if (!Array.isArray(list)) continue;
    for (const id of list) if (typeof id === "string" && id) unique.add(id);
  }
  return unique.size;
}

export function computeActivityStats(
  dailyProblems = {},
  { allTimeSolved = null, selection = LAST_YEAR_SELECTION, nowDate = new Date() } = {}
) {
  const today = toLocalMidnight(nowDate);
  const lastYearSolved = countUniqueSolvedInDateRange(
    dailyProblems,
    new Date(today.getFullYear() - 1, today.getMonth(), today.getDate()),
    today
  );
  const lastMonthSolved = countUniqueSolvedInDateRange(dailyProblems, addDays(today, -30), today);

  let middleSolved = lastYearSolved;
  let middleLabel = "solved for the last year";
  if (selection !== LAST_YEAR_SELECTION) {
    const year = Number.parseInt(String(selection), 10);
    if (Number.isFinite(year)) {
      middleSolved = countUniqueSolvedInDateRange(
        dailyProblems,
        new Date(year, 0, 1),
        year === today.getFullYear() ? today : new Date(year, 11, 31)
      );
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

export const formatTooltipDate = (date) =>
  `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;

export function formatCellTooltip(cell) {
  if (!cell) return "";
  const dateLabel = formatTooltipDate(cell.date);
  if (cell.isFuture) return dateLabel;
  if (cell.count === 0) return `No problems solved on ${dateLabel}`;
  return `${cell.count} ${cell.count === 1 ? "problem" : "problems"} solved on ${dateLabel}`;
}
