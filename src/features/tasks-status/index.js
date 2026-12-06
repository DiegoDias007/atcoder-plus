import { extractTaskScreenName } from "../../atcoder/parsers.js";
import { areAllTasksAccepted, computeTaskStatuses } from "./status.js";

function findTaskRows(doc = document) {
  const scope = doc.getElementById("main-container") || doc;
  const rows = scope.querySelectorAll("table.table tbody tr");
  const result = [];

  for (const row of rows) {
    const link = row.querySelector('a[href*="/tasks/"]');
    if (!link) continue;
    const taskScreenName = extractTaskScreenName(link.getAttribute("href") || "");
    if (!taskScreenName) continue;
    result.push({ row, taskScreenName });
  }

  return result;
}

function applyTaskStatuses(taskRows, statuses) {
  for (const { row, taskScreenName } of taskRows) {
    const status = statuses[taskScreenName];
    const isAc = status === "ac";
    const isAttempted = status === "attempted";

    row.classList.toggle("success", isAc);
    row.classList.toggle("au-task-ac", isAc);
    row.classList.toggle("danger", isAttempted);
    row.classList.toggle("au-task-attempted", isAttempted);
  }
}

/**
 * Highlights solved (green) and attempted-unsolved (soft red) problems on
 * AtCoder's contest Tasks list page (`/contests/<id>/tasks`).
 */
export async function mountTasksStatusFeature({ contestId, client }) {
  const taskRows = findTaskRows();
  if (taskRows.length === 0) return;

  const allowedTaskSet = new Set(taskRows.map((entry) => entry.taskScreenName));

  // Paint immediately from sessionStorage cache to avoid flicker on back-navigation
  const cached = client.readTasksStatusCache(contestId);
  if (cached) {
    applyTaskStatuses(taskRows, cached);
  }

  // Always revalidate in the background so newly submitted solutions update right away
  const submissions = await client.fetchMyContestSubmissions(contestId, {
    stopWhen: (collected) => areAllTasksAccepted(collected, allowedTaskSet),
  });
  if (!submissions) return;

  const freshStatuses = computeTaskStatuses(submissions, allowedTaskSet);
  client.writeTasksStatusCache(contestId, freshStatuses);
  applyTaskStatuses(taskRows, freshStatuses);
}
