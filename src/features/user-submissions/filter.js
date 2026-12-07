export const DEFAULT_PAGE_SIZE = 25;

const pad2 = (n) => (n < 10 ? `0${n}` : `${n}`);

export function formatSubmissionTime(epochSecond) {
  if (typeof epochSecond !== "number" || !Number.isFinite(epochSecond)) return "-";
  const d = new Date(epochSecond * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatScore(point) {
  if (typeof point !== "number" || !Number.isFinite(point)) return "0";
  return Number.isInteger(point) ? String(point) : String(Math.round(point * 100) / 100);
}

export function formatCodeSize(length) {
  return typeof length === "number" && Number.isFinite(length) && length >= 0
    ? `${Math.round(length)} Byte`
    : "-";
}

export function formatExecTime(execTime) {
  return typeof execTime === "number" && Number.isFinite(execTime) && execTime >= 0
    ? `${Math.round(execTime)} ms`
    : "-";
}

export function resolveProblemTitle(problemId, problemTitles) {
  if (!problemId) return "-";
  const title = problemTitles?.[problemId];
  return typeof title === "string" && title.trim() ? title.trim() : problemId;
}

export function sortSubmissions(submissions, { sortBy = "epoch_second", sortDir = "desc" } = {}) {
  if (!Array.isArray(submissions)) return [];
  const dir = sortDir === "asc" ? 1 : -1;
  const fallback = sortBy === "epoch_second" ? 0 : -1;
  return submissions.slice().sort((a, b) => {
    const va = typeof a[sortBy] === "number" ? a[sortBy] : fallback;
    const vb = typeof b[sortBy] === "number" ? b[sortBy] : fallback;
    if (va !== vb) return (va - vb) * dir;
    return a.epoch_second !== b.epoch_second ? b.epoch_second - a.epoch_second : b.id - a.id;
  });
}

export function paginateSubmissions(submissions, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const totalItems = Array.isArray(submissions) ? submissions.length : 0;
  const safePageSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
  const start = (safePage - 1) * safePageSize;
  return {
    items: Array.isArray(submissions) ? submissions.slice(start, start + safePageSize) : [],
    page: safePage,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}
