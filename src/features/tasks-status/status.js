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

const PENDING_VERDICTS = new Set(["WJ", "WR"]);
const JUDGING_PROGRESS_RE = /^\d+\/\d+$/;

function isNewerSubmission(incoming, current) {
  const incomingTs = typeof incoming.timestampMs === "number" ? incoming.timestampMs : null;
  const currentTs = typeof current.timestampMs === "number" ? current.timestampMs : null;
  if (incomingTs === null || currentTs === null) {
    return false;
  }
  if (incomingTs !== currentTs) {
    return incomingTs > currentTs;
  }
  const incomingId = typeof incoming.submissionId === "number" ? incoming.submissionId : null;
  const currentId = typeof current.submissionId === "number" ? current.submissionId : null;
  if (incomingId !== null && currentId !== null) {
    return incomingId > currentId;
  }
  return false;
}

/**
 * Compute per-task display verdicts (e.g. "AC", "WA", "CE", "TLE") from contest submissions.
 * - Any "AC" always takes precedence over non-AC attempts.
 * - Otherwise, keeps the latest submission's verdict (using timestamps when present,
 *   or preserving newest-first input order from AtCoder's `/submissions/me`).
 * - Empty verdicts are ignored.
 */
export function computeTaskStatuses(submissions, allowedTaskSet = null) {
  const bestByTask = new Map();

  for (const sub of submissions || []) {
    if (!sub || !sub.taskScreenName) continue;
    if (allowedTaskSet && !allowedTaskSet.has(sub.taskScreenName)) continue;

    const verdict = typeof sub.status === "string" ? sub.status.trim() : "";
    if (!verdict) continue;

    const existing = bestByTask.get(sub.taskScreenName);
    if (verdict === "AC") {
      bestByTask.set(sub.taskScreenName, {
        verdict: "AC",
        timestampMs: sub.timestampMs,
        submissionId: sub.submissionId,
      });
      continue;
    }

    if (existing?.verdict === "AC") continue;

    if (!existing || isNewerSubmission(sub, existing)) {
      bestByTask.set(sub.taskScreenName, {
        verdict,
        timestampMs: sub.timestampMs,
        submissionId: sub.submissionId,
      });
    }
  }

  const statuses = {};
  for (const [taskScreenName, entry] of bestByTask) {
    statuses[taskScreenName] = entry.verdict;
  }
  return statuses;
}

/**
 * Map an AtCoder verdict string to its native Bootstrap label class,
 * left accent bar class, and tooltip title.
 */
export function getVerdictBadgeMeta(verdict) {
  const text = typeof verdict === "string" ? verdict.trim() : "";
  if (!text) return null;

  if (text === "AC") {
    return {
      text,
      labelClass: "label-success",
      barClass: "au-task-bar-ac",
      title: VERDICT_TITLES.AC,
    };
  }

  if (PENDING_VERDICTS.has(text) || JUDGING_PROGRESS_RE.test(text)) {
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

/**
 * Return true when every task in `requiredTaskSet` already has an "AC" status.
 */
export function areAllTasksAccepted(submissions, requiredTaskSet) {
  if (!requiredTaskSet || requiredTaskSet.size === 0) return false;
  const accepted = new Set();
  for (const sub of submissions || []) {
    if (sub?.status === "AC" && requiredTaskSet.has(sub.taskScreenName)) {
      accepted.add(sub.taskScreenName);
      if (accepted.size === requiredTaskSet.size) {
        return true;
      }
    }
  }
  return false;
}
