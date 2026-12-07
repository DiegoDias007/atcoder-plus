export { getVerdictBadgeMeta } from "../../shared/verdict-badge.js";

function isNewerSubmission(inc, cur) {
  if (typeof inc.timestampMs !== "number" || typeof cur.timestampMs !== "number") return false;
  if (inc.timestampMs !== cur.timestampMs) return inc.timestampMs > cur.timestampMs;
  return (
    typeof inc.submissionId === "number" &&
    typeof cur.submissionId === "number" &&
    inc.submissionId > cur.submissionId
  );
}

export function computeTaskStatuses(submissions, allowedTaskSet = null) {
  const best = new Map();
  for (const sub of submissions || []) {
    if (!sub?.taskScreenName || (allowedTaskSet && !allowedTaskSet.has(sub.taskScreenName))) {
      continue;
    }
    const verdict = typeof sub.status === "string" ? sub.status.trim() : "";
    if (!verdict) continue;
    const existing = best.get(sub.taskScreenName);
    if (verdict === "AC") {
      best.set(sub.taskScreenName, {
        verdict: "AC",
        timestampMs: sub.timestampMs,
        submissionId: sub.submissionId,
      });
    } else if (existing?.verdict !== "AC" && (!existing || isNewerSubmission(sub, existing))) {
      best.set(sub.taskScreenName, {
        verdict,
        timestampMs: sub.timestampMs,
        submissionId: sub.submissionId,
      });
    }
  }
  const statuses = {};
  for (const [task, entry] of best) statuses[task] = entry.verdict;
  return statuses;
}

export function areAllTasksAccepted(submissions, requiredTaskSet) {
  if (!requiredTaskSet || requiredTaskSet.size === 0) return false;
  const accepted = new Set();
  for (const sub of submissions || []) {
    if (sub?.status === "AC" && requiredTaskSet.has(sub.taskScreenName)) {
      accepted.add(sub.taskScreenName);
      if (accepted.size === requiredTaskSet.size) return true;
    }
  }
  return false;
}
