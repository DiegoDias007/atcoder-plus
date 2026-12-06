export const IGNORED_VERDICTS = new Set(["CE", "WJ", "WR", ""]);

/**
 * Compute per-task status ("ac" | "attempted") from a list of contest submissions.
 * - Any "AC" marks the task as "ac" (always takes precedence over non-AC attempts).
 * - Any non-ignored, non-AC verdict marks the task as "attempted" if not already "ac".
 * - Ignored verdicts ("CE", "WJ", "WR", "") do not mark a task as attempted.
 */
export function computeTaskStatuses(submissions, allowedTaskSet = null) {
  const statuses = {};

  for (const sub of submissions || []) {
    if (!sub || !sub.taskScreenName) continue;
    if (allowedTaskSet && !allowedTaskSet.has(sub.taskScreenName)) continue;

    if (sub.status === "AC") {
      statuses[sub.taskScreenName] = "ac";
    } else if (!IGNORED_VERDICTS.has(sub.status) && statuses[sub.taskScreenName] !== "ac") {
      statuses[sub.taskScreenName] = "attempted";
    }
  }

  return statuses;
}

/**
 * Return true when every task in `requiredTaskSet` already has an "ac" status.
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
