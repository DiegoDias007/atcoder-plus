import { isPendingVerdict } from "../../atcoder/parsers.js";

export const IGNORED_VERDICTS = new Set(["CE", "WJ", "WR", ""]);

function isIgnoredVerdict(status) {
  return status === "CE" || isPendingVerdict(status);
}

/**
 * Build a deduplicated list of target handles (favorites + logged-in user).
 * Preserves original casing of the first occurrence.
 */
export function buildTargetUsers(favorites, currentUser) {
  const seen = new Set();
  const result = [];

  const add = (name) => {
    if (typeof name !== "string") return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(trimmed);
  };

  if (currentUser) add(currentUser);
  if (Array.isArray(favorites)) {
    for (const fav of favorites) add(fav);
  }

  return result;
}

/**
 * Prioritize target users so the friends most likely to appear in upsolve rows
 * are fetched in the earliest worker waves:
 * 1. Logged-in user first
 * 2. Users with known upsolve activity in the current contest (SWR revalidation)
 * 3. Users with more recent upsolve hits across prior contests
 * 4. More recently active upsolvers
 * 5. Original relative order (participants before non-participants)
 */
export function prioritizeTargetUsers(
  targetUsers,
  { currentUser = null, cachedActiveUsers = null, activityStats = null } = {}
) {
  if (!Array.isArray(targetUsers) || targetUsers.length <= 1) {
    return Array.isArray(targetUsers) ? [...targetUsers] : [];
  }

  const currentKey = typeof currentUser === "string" ? currentUser.trim().toLowerCase() : null;
  const activeSet = cachedActiveUsers instanceof Set ? cachedActiveUsers : null;
  const stats = activityStats && typeof activityStats === "object" ? activityStats : null;

  return targetUsers
    .map((username, originalIndex) => {
      const key = username.toLowerCase();
      const isCurrent = Boolean(currentKey && key === currentKey);
      const isCachedActive = Boolean(activeSet?.has(key));
      const entry = stats?.[key];
      const hitCount = Array.isArray(entry?.hitContests) ? entry.hitContests.length : 0;
      const lastHitAt = typeof entry?.lastHitAt === "number" ? entry.lastHitAt : 0;
      return { username, originalIndex, isCurrent, isCachedActive, hitCount, lastHitAt };
    })
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.isCachedActive !== b.isCachedActive) return a.isCachedActive ? -1 : 1;
      if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
      if (b.lastHitAt !== a.lastHitAt) return b.lastHitAt - a.lastHitAt;
      return a.originalIndex - b.originalIndex;
    })
    .map((item) => item.username);
}

/**
 * Aggregate a single user's submissions into out-of-contest (upsolve) stats.
 *
 * Only submissions strictly after `endTimeMs` are included.
 * Rules mirror AtCoder's scoring:
 * - `CE` and `WJ` do not count as wrong attempts.
 * - If the user has at least one `AC` after `endTimeMs` for a task:
 *   - `accepted = true`
 *   - `score = max score among out-of-contest AC submissions for that task`
 *   - `wrongCount = number of non-AC, non-CE/WJ submissions after `endTimeMs`
 *     that occurred BEFORE the earliest out-of-contest AC.
 *   - `submissionUrl = URL of the latest out-of-contest AC.`
 * - `totalWrong` sums only wrong attempts on accepted problems (matching AtCoder's
 *   standings penalty display next to Score).
 * - Otherwise, if the user has non-CE/WJ attempts after `endTimeMs`:
 *   - `accepted = false`
 *   - `score = 0`
 *   - `wrongCount = total non-CE/WJ out-of-contest attempts`
 *   - `submissionUrl = URL of the latest out-of-contest attempt.`
 */
export function aggregateUserUpsolves(username, submissions, endTimeMs, allowedTaskSet) {
  const outOfContest = (submissions || []).filter((sub) => {
    if (!sub || typeof sub.timestampMs !== "number") return false;
    if (typeof endTimeMs === "number" && sub.timestampMs <= endTimeMs) return false;
    if (allowedTaskSet && !allowedTaskSet.has(sub.taskScreenName)) return false;
    return true;
  });

  // Sort chronologically (oldest first) so we can accurately count wrong attempts before first AC
  outOfContest.sort((a, b) => a.timestampMs - b.timestampMs);

  const byTask = new Map();
  for (const sub of outOfContest) {
    if (!byTask.has(sub.taskScreenName)) {
      byTask.set(sub.taskScreenName, []);
    }
    byTask.get(sub.taskScreenName).push(sub);
  }

  const taskResults = {};
  let totalScore = 0;
  let solvedCount = 0;
  let totalWrong = 0;
  let hasAnyActivity = false;

  for (const [taskScreenName, list] of byTask.entries()) {
    let firstAcIndex = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].status === "AC") {
        firstAcIndex = i;
        break;
      }
    }

    if (firstAcIndex !== -1) {
      let wrongBeforeAc = 0;
      for (let i = 0; i < firstAcIndex; i++) {
        if (!isIgnoredVerdict(list[i].status)) {
          wrongBeforeAc++;
        }
      }

      let maxScore = list[firstAcIndex].score;
      let latestAc = list[firstAcIndex];
      for (let i = firstAcIndex + 1; i < list.length; i++) {
        if (list[i].status === "AC") {
          if (list[i].score > maxScore) {
            maxScore = list[i].score;
          }
          latestAc = list[i];
        }
      }

      taskResults[taskScreenName] = {
        accepted: true,
        score: maxScore,
        wrongCount: wrongBeforeAc,
        submissionUrl: latestAc.submissionUrl || null,
      };
      totalScore += maxScore;
      solvedCount += 1;
      totalWrong += wrongBeforeAc;
      hasAnyActivity = true;
    } else {
      let wrongAttempts = 0;
      let latestSub = null;
      for (const sub of list) {
        if (!isIgnoredVerdict(sub.status)) {
          wrongAttempts++;
          latestSub = sub;
        }
      }

      if (wrongAttempts > 0) {
        taskResults[taskScreenName] = {
          accepted: false,
          score: 0,
          wrongCount: wrongAttempts,
          submissionUrl: latestSub ? latestSub.submissionUrl || null : null,
        };
        hasAnyActivity = true;
      }
    }
  }

  return {
    username,
    totalScore,
    solvedCount,
    totalWrong,
    hasAnyActivity,
    taskResults,
  };
}

/**
 * Sort upsolve rows:
 * 1. Higher solvedCount first
 * 2. Higher totalScore first
 * 3. Lower totalWrong first
 * 4. Username alphabetically (case-insensitive)
 */
export function sortUpsolveRows(rows) {
  return [...rows].sort((a, b) => {
    if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount;
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (a.totalWrong !== b.totalWrong) return a.totalWrong - b.totalWrong;
    return a.username.toLowerCase().localeCompare(b.username.toLowerCase());
  });
}

/**
 * Map an AtCoder rating integer to its standard CSS color class.
 */
export function getRatingColorClass(rating) {
  if (typeof rating !== "number" || rating <= 0) return "user-unrated";
  if (rating < 400) return "user-gray";
  if (rating < 800) return "user-brown";
  if (rating < 1200) return "user-green";
  if (rating < 1600) return "user-cyan";
  if (rating < 2000) return "user-blue";
  if (rating < 2400) return "user-yellow";
  if (rating < 2800) return "user-orange";
  return "user-red";
}
