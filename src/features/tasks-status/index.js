import { computeSubmissionWatermark, mergeSubmissions } from "../../atcoder/client.js";
import { extractTaskScreenName } from "../../atcoder/parsers.js";
import {
  attachVerdictTooltip,
  getVerdictBadgeMeta,
  syncVerdictBadge,
} from "../../shared/verdict-badge.js";
import { areAllTasksAccepted, computeTaskStatuses } from "./status.js";

const BAR_CLASSES = ["au-task-bar-ac", "au-task-bar-warn", "au-task-bar-pending"];

function findTaskRows(doc = document) {
  const scope = doc.getElementById("main-container") || doc;
  const result = [];
  for (const row of scope.querySelectorAll("table.table tbody tr")) {
    const cells = Array.from(row.children || []).filter((c) => c.tagName === "TD");
    const linkCells = cells.filter((c) => c.querySelector('a[href*="/tasks/"]'));
    if (linkCells.length === 0) continue;
    const taskScreenName = extractTaskScreenName(
      linkCells[0].querySelector('a[href*="/tasks/"]')?.getAttribute("href") || ""
    );
    if (!taskScreenName) continue;
    result.push({
      row,
      table: row.closest("table"),
      letterCell: cells[0],
      nameCell: linkCells.length >= 2 ? linkCells[1] : linkCells[0],
      taskScreenName,
    });
  }
  return result;
}

function ensureTaskNameWrap(nameCell, doc) {
  for (const child of nameCell.children || []) {
    if (child.dataset?.auRole === "task-name-wrap") return child;
  }
  const wrap = doc.createElement("div");
  wrap.className = "au-task-name-wrap";
  wrap.dataset.auRole = "task-name-wrap";
  const mainSpan = doc.createElement("span");
  mainSpan.className = "au-task-name-main";
  mainSpan.dataset.auRole = "task-name-main";
  for (const node of Array.from(nameCell.childNodes || nameCell.children || [])) {
    mainSpan.appendChild(node);
  }
  wrap.appendChild(mainSpan);
  nameCell.appendChild(wrap);
  return wrap;
}

export function applyTaskStatuses(taskRows, statuses, doc = document) {
  const tables = new Set();
  for (const { table } of taskRows) if (table) tables.add(table);
  for (const table of tables) {
    table.classList?.add("au-tasks-status-table");
    attachVerdictTooltip(table, doc);
  }

  for (const { letterCell, nameCell, taskScreenName } of taskRows) {
    const meta = getVerdictBadgeMeta(statuses?.[taskScreenName]);
    if (letterCell) {
      for (const cls of BAR_CLASSES) letterCell.classList?.toggle(cls, meta?.barClass === cls);
      if (meta) {
        if (letterCell.dataset) letterCell.dataset.auTooltip = meta.title;
        letterCell.setAttribute?.("data-au-tooltip", meta.title);
      } else {
        if (letterCell.dataset) delete letterCell.dataset.auTooltip;
        letterCell.removeAttribute?.("data-au-tooltip");
      }
    }
    if (!nameCell) continue;
    const wrap = ensureTaskNameWrap(nameCell, doc);
    let badge =
      Array.from(wrap.children || []).find((c) => c.dataset?.auRole === "task-status-badge") ||
      null;
    if (!meta) {
      if (badge) typeof badge.remove === "function" ? badge.remove() : wrap.removeChild?.(badge);
      continue;
    }
    if (!badge) {
      badge = doc.createElement("span");
      badge.dataset.auRole = "task-status-badge";
      wrap.appendChild(badge);
    }
    syncVerdictBadge(badge, meta);
  }
}

export async function mountTasksStatusFeature({ contestId, client, doc = document }) {
  const taskRows = findTaskRows(doc);
  if (taskRows.length === 0) return;

  const allowedTaskSet = new Set(taskRows.map((r) => r.taskScreenName));
  const cacheEntry = client.readTasksStatusCacheEntry?.(contestId) || null;
  const cachedStatuses = cacheEntry ? cacheEntry.statuses : client.readTasksStatusCache(contestId);
  const cachedSubmissions = cacheEntry?.submissions || null;
  if (cachedStatuses) applyTaskStatuses(taskRows, cachedStatuses, doc);

  const wm = cachedSubmissions?.length > 0 ? computeSubmissionWatermark(cachedSubmissions) : null;
  const incremental = Boolean(
    wm && !wm.hasPendingVerdict && (wm.latestSubmissionId != null || wm.latestTimestampMs != null)
  );

  const fetched = await client.fetchMyContestSubmissions(contestId, {
    stopAtSubmissionId: incremental ? wm.latestSubmissionId : null,
    stopAtTimestampMs: incremental ? wm.latestTimestampMs : null,
    stopWhen: (collected) =>
      areAllTasksAccepted(
        incremental ? mergeSubmissions(collected, cachedSubmissions) : collected,
        allowedTaskSet
      ),
  });
  if (!fetched) return;

  const effective = incremental ? mergeSubmissions(fetched, cachedSubmissions) : fetched;
  const freshStatuses = computeTaskStatuses(effective, allowedTaskSet);
  client.writeTasksStatusCache(contestId, freshStatuses, effective);
  applyTaskStatuses(taskRows, freshStatuses, doc);
}
