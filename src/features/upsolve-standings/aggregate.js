import { isPendingVerdict } from "../../atcoder/parsers.js";

const isIgnoredVerdict = (status) => status === "CE" || isPendingVerdict(status);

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
  for (const fav of Array.isArray(favorites) ? favorites : []) add(fav);
  return result;
}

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
    .map((username, idx) => {
      const key = username.toLowerCase();
      const entry = stats?.[key];
      return {
        username,
        idx,
        isCurrent: Boolean(currentKey && key === currentKey),
        isCachedActive: Boolean(activeSet?.has(key)),
        hitCount: Array.isArray(entry?.hitContests) ? entry.hitContests.length : 0,
        lastHitAt: typeof entry?.lastHitAt === "number" ? entry.lastHitAt : 0,
      };
    })
    .sort(
      (a, b) =>
        Number(b.isCurrent) - Number(a.isCurrent) ||
        Number(b.isCachedActive) - Number(a.isCachedActive) ||
        b.hitCount - a.hitCount ||
        b.lastHitAt - a.lastHitAt ||
        a.idx - b.idx
    )
    .map((x) => x.username);
}

export function aggregateUserUpsolves(username, submissions, endTimeMs, allowedTaskSet) {
  const outOfContest = [];
  for (const sub of submissions || []) {
    if (!sub || typeof sub.timestampMs !== "number") continue;
    if (typeof endTimeMs === "number" && sub.timestampMs <= endTimeMs) continue;
    if (allowedTaskSet && !allowedTaskSet.has(sub.taskScreenName)) continue;
    outOfContest.push(sub);
  }
  outOfContest.sort((a, b) => a.timestampMs - b.timestampMs);

  const byTask = new Map();
  for (const sub of outOfContest) {
    let list = byTask.get(sub.taskScreenName);
    if (!list) {
      list = [];
      byTask.set(sub.taskScreenName, list);
    }
    list.push(sub);
  }

  const taskResults = {};
  let totalScore = 0;
  let solvedCount = 0;
  let totalWrong = 0;
  let hasAnyActivity = false;

  for (const [taskScreenName, list] of byTask.entries()) {
    let accepted = false;
    let wrongBeforeAc = 0;
    let wrongTotal = 0;
    let maxScore = 0;
    let latestAcUrl = null;
    let latestAttemptUrl = null;

    for (const sub of list) {
      if (sub.status === "AC") {
        if (!accepted) {
          accepted = true;
          wrongBeforeAc = wrongTotal;
          maxScore = sub.score;
        } else if (sub.score > maxScore) {
          maxScore = sub.score;
        }
        latestAcUrl = sub.submissionUrl || null;
      } else if (!isIgnoredVerdict(sub.status)) {
        wrongTotal++;
        latestAttemptUrl = sub.submissionUrl || null;
      }
    }

    if (accepted) {
      taskResults[taskScreenName] = {
        accepted: true,
        score: maxScore,
        wrongCount: wrongBeforeAc,
        submissionUrl: latestAcUrl,
      };
      totalScore += maxScore;
      solvedCount += 1;
      totalWrong += wrongBeforeAc;
      hasAnyActivity = true;
    } else if (wrongTotal > 0) {
      taskResults[taskScreenName] = {
        accepted: false,
        score: 0,
        wrongCount: wrongTotal,
        submissionUrl: latestAttemptUrl,
      };
      hasAnyActivity = true;
    }
  }

  return { username, totalScore, solvedCount, totalWrong, hasAnyActivity, taskResults };
}

export function sortUpsolveRows(rows) {
  return [...rows].sort(
    (a, b) =>
      b.solvedCount - a.solvedCount ||
      b.totalScore - a.totalScore ||
      a.totalWrong - b.totalWrong ||
      a.username.toLowerCase().localeCompare(b.username.toLowerCase())
  );
}
