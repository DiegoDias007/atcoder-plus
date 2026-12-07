import { isPendingVerdict } from "../../atcoder/parsers.js";

const VERDICT_TITLES = {
  AC: "Accepted",
  WA: "Wrong Answer",
  TLE: "Time Limit Exceeded",
  MLE: "Memory Limit Exceeded",
  RE: "Runtime Error",
  CE: "Compilation Error",
  OLE: "Output Limit Exceeded",
  QLE: "Query Limit Exceeded",
  IE: "Internal Error",
  WJ: "Waiting for Judging",
  WR: "Waiting for Rejudging",
};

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
    if (!sub?.taskScreenName || (allowedTaskSet && !allowedTaskSet.has(sub.taskScreenName)))
      continue;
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

export function getVerdictBadgeMeta(verdict) {
  const text = typeof verdict === "string" ? verdict.trim() : "";
  if (!text) return null;
  if (text === "AC")
    return {
      text,
      labelClass: "label-success",
      barClass: "au-task-bar-ac",
      title: VERDICT_TITLES.AC,
    };
  if (isPendingVerdict(text)) {
    return {
      text,
      labelClass: "label-default",
      barClass: "au-task-bar-pending",
      title: VERDICT_TITLES[text] || "Judging",
    };
  }
  return {
    text,
    labelClass: "label-warning",
    barClass: "au-task-bar-warn",
    title: VERDICT_TITLES[text] || text,
  };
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
