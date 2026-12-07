export const DEFAULT_PAGE_SIZE = 25;

export const KNOWN_STATUSES = [
  "AC",
  "WA",
  "TLE",
  "MLE",
  "RE",
  "CE",
  "QLE",
  "OLE",
  "IE",
  "WJ",
  "WR",
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Format Unix epoch seconds into local `YYYY-MM-DD HH:MM:SS` matching AtCoder's native table.
 */
export function formatSubmissionTime(epochSecond) {
  if (typeof epochSecond !== "number" || !Number.isFinite(epochSecond)) return "-";
  const d = new Date(epochSecond * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Format submission score (drop `.0` for integer points).
 */
export function formatScore(point) {
  if (typeof point !== "number" || !Number.isFinite(point)) return "0";
  return Number.isInteger(point) ? String(point) : String(Math.round(point * 100) / 100);
}

/**
 * Format code size in bytes (`1764 Byte`).
 */
export function formatCodeSize(length) {
  if (typeof length !== "number" || !Number.isFinite(length) || length < 0) return "-";
  return `${Math.round(length)} Byte`;
}

/**
 * Format execution time in ms (`99 ms`).
 */
export function formatExecTime(execTime) {
  if (typeof execTime !== "number" || !Number.isFinite(execTime) || execTime < 0) return "-";
  return `${Math.round(execTime)} ms`;
}

/**
 * Resolve the display title for a problem using `problemTitles`, falling back to `problem_id`.
 */
export function resolveProblemTitle(problemId, problemTitles) {
  if (!problemId) return "-";
  const title = problemTitles?.[problemId];
  return typeof title === "string" && title.trim() ? title.trim() : problemId;
}

/**
 * Extract sorted unique languages present in the user's submissions.
 */
export function extractLanguages(submissions) {
  if (!Array.isArray(submissions)) return [];
  const set = new Set();
  for (const sub of submissions) {
    if (sub?.language) set.add(sub.language);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/**
 * Extract statuses present in submissions, ordered by `KNOWN_STATUSES` then alphabetically.
 */
export function extractStatuses(submissions) {
  if (!Array.isArray(submissions)) return [];
  const set = new Set();
  for (const sub of submissions) {
    if (sub?.result) set.add(sub.result);
  }
  const orderMap = new Map(KNOWN_STATUSES.map((s, i) => [s, i]));
  return Array.from(set).sort((a, b) => {
    const ia = orderMap.has(a) ? orderMap.get(a) : Number.MAX_SAFE_INTEGER;
    const ib = orderMap.has(b) ? orderMap.get(b) : Number.MAX_SAFE_INTEGER;
    if (ia !== ib) return ia - ib;
    return a.localeCompare(b);
  });
}

/**
 * Filter submissions by query (matches contest_id, problem_id, or resolved title), language, and status.
 */
export function filterSubmissions(
  submissions,
  { query = "", language = "", status = "" } = {},
  problemTitles = {}
) {
  if (!Array.isArray(submissions) || submissions.length === 0) return [];
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  const lang = typeof language === "string" ? language.trim() : "";
  const stat = typeof status === "string" ? status.trim() : "";

  if (!q && !lang && !stat) return submissions.slice();

  return submissions.filter((sub) => {
    if (!sub) return false;
    if (lang && sub.language !== lang) return false;
    if (stat && sub.result !== stat) return false;
    if (q) {
      const contest = (sub.contest_id || "").toLowerCase();
      const problemId = (sub.problem_id || "").toLowerCase();
      const title = resolveProblemTitle(sub.problem_id, problemTitles).toLowerCase();
      if (!contest.includes(q) && !problemId.includes(q) && !title.includes(q)) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Sort submissions by one of: `epoch_second`, `point`, `length`, `execution_time`.
 */
export function sortSubmissions(submissions, { sortBy = "epoch_second", sortDir = "desc" } = {}) {
  if (!Array.isArray(submissions)) return [];
  const dir = sortDir === "asc" ? 1 : -1;

  function metric(sub) {
    switch (sortBy) {
      case "point":
        return typeof sub.point === "number" ? sub.point : -1;
      case "length":
        return typeof sub.length === "number" ? sub.length : -1;
      case "execution_time":
        return typeof sub.execution_time === "number" ? sub.execution_time : -1;
      default:
        return typeof sub.epoch_second === "number" ? sub.epoch_second : 0;
    }
  }

  return submissions.slice().sort((a, b) => {
    const va = metric(a);
    const vb = metric(b);
    if (va !== vb) return (va - vb) * dir;
    if (a.epoch_second !== b.epoch_second) return b.epoch_second - a.epoch_second;
    return b.id - a.id;
  });
}

/**
 * Paginate an array of submissions (1-indexed page).
 */
export function paginateSubmissions(submissions, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const totalItems = Array.isArray(submissions) ? submissions.length : 0;
  const safePageSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
  const startIndex = (safePage - 1) * safePageSize;
  const items = Array.isArray(submissions)
    ? submissions.slice(startIndex, startIndex + safePageSize)
    : [];

  return {
    items,
    page: safePage,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}
