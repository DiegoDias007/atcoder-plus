import { computeSubmissionWatermark, mergeSubmissions } from "../../atcoder/client.js";
import { extractTaskScreenName } from "../../atcoder/parsers.js";
import { areAllTasksAccepted, computeTaskStatuses, getVerdictBadgeMeta } from "./status.js";

const BAR_CLASSES = ["au-task-bar-ac", "au-task-bar-warn", "au-task-bar-pending"];
const TOOLTIP_MARGIN_PX = 8;
const TOOLTIP_TOP_CLEARANCE_PX = 56;
const TOOLTIP_ARROW_INSET_PX = 10;

function getOrCreateStatusTooltip(doc) {
  const body = doc?.body;
  if (!body || typeof doc.createElement !== "function") return null;

  let tooltip = doc.getElementById?.("au-task-status-tooltip") || null;
  if (tooltip) {
    return {
      el: tooltip,
      arrow: tooltip.querySelector(".tooltip-arrow"),
      inner: tooltip.querySelector(".tooltip-inner"),
    };
  }

  tooltip = doc.createElement("div");
  tooltip.id = "au-task-status-tooltip";
  tooltip.className = "tooltip top fade au-task-status-tooltip";
  tooltip.setAttribute?.("role", "tooltip");
  tooltip.style.position = "fixed";
  tooltip.style.display = "none";

  const arrow = doc.createElement("div");
  arrow.className = "tooltip-arrow";

  const inner = doc.createElement("div");
  inner.className = "tooltip-inner";

  tooltip.appendChild(arrow);
  tooltip.appendChild(inner);
  body.appendChild(tooltip);

  return { el: tooltip, arrow, inner };
}

function attachStatusTooltip(table, doc) {
  if (!table || typeof table.addEventListener !== "function") return;
  if (table.dataset?.auStatusTooltipBound === "1") return;

  const tooltip = getOrCreateStatusTooltip(doc);
  if (!tooltip || !tooltip.inner || !tooltip.arrow) return;

  if (table.dataset) {
    table.dataset.auStatusTooltipBound = "1";
  }

  let activeTarget = null;

  function hide() {
    activeTarget = null;
    tooltip.el.className = "tooltip top fade au-task-status-tooltip";
    tooltip.el.style.display = "none";
  }

  function show(target) {
    const text = target?.dataset?.auTooltip;
    if (!text) {
      hide();
      return;
    }

    activeTarget = target;
    tooltip.inner.textContent = text;
    tooltip.el.className = "tooltip top fade au-task-status-tooltip";
    tooltip.el.style.left = "0px";
    tooltip.el.style.top = "0px";
    tooltip.el.style.display = "block";

    const targetRect = target.getBoundingClientRect();
    const tipRect = tooltip.el.getBoundingClientRect();
    const viewportWidth = doc.defaultView?.innerWidth || 1024;
    const centerX = targetRect.left + targetRect.width / 2;

    const maxLeft = Math.max(TOOLTIP_MARGIN_PX, viewportWidth - tipRect.width - TOOLTIP_MARGIN_PX);
    const left = Math.min(Math.max(TOOLTIP_MARGIN_PX, centerX - tipRect.width / 2), maxLeft);
    const placeAbove = targetRect.top - tipRect.height >= TOOLTIP_TOP_CLEARANCE_PX;
    const top = placeAbove ? targetRect.top - tipRect.height : targetRect.bottom;

    const arrowMaxX = Math.max(TOOLTIP_ARROW_INSET_PX, tipRect.width - TOOLTIP_ARROW_INSET_PX);
    const arrowX = Math.min(Math.max(TOOLTIP_ARROW_INSET_PX, centerX - left), arrowMaxX);

    tooltip.el.className = `tooltip ${placeAbove ? "top" : "bottom"} fade in au-task-status-tooltip`;
    tooltip.el.style.left = `${Math.round(left)}px`;
    tooltip.el.style.top = `${Math.round(top)}px`;
    tooltip.arrow.style.left = `${Math.round(arrowX)}px`;
  }

  table.addEventListener("mouseover", (event) => {
    const target = event.target?.closest?.("[data-au-tooltip]");
    if (target && target !== activeTarget) {
      show(target);
    }
  });

  table.addEventListener("mouseout", (event) => {
    if (!activeTarget) return;
    const leavingTarget = event.target?.closest?.("[data-au-tooltip]");
    const enteringTarget = event.relatedTarget?.closest?.("[data-au-tooltip]");
    if (leavingTarget === activeTarget && enteringTarget !== activeTarget) {
      hide();
    }
  });

  doc.defaultView?.addEventListener?.(
    "scroll",
    () => {
      if (activeTarget) hide();
    },
    { passive: true }
  );
}

function findTaskRows(doc = document) {
  const scope = doc.getElementById("main-container") || doc;
  const rows = scope.querySelectorAll("table.table tbody tr");
  const result = [];

  for (const row of rows) {
    const cells = Array.from(row.children || []).filter((el) => el.tagName === "TD");
    if (cells.length === 0) continue;

    const taskLinkCells = cells.filter((cell) => cell.querySelector('a[href*="/tasks/"]'));
    if (taskLinkCells.length === 0) continue;

    const link = taskLinkCells[0].querySelector('a[href*="/tasks/"]');
    const taskScreenName = extractTaskScreenName(link?.getAttribute("href") || "");
    if (!taskScreenName) continue;

    const letterCell = cells[0];
    const nameCell = taskLinkCells.length >= 2 ? taskLinkCells[1] : taskLinkCells[0];
    result.push({ row, table: row.closest("table"), letterCell, nameCell, taskScreenName });
  }

  return result;
}

function ensureTaskNameWrap(nameCell, doc = document) {
  for (const child of nameCell.children || []) {
    if (child.dataset?.auRole === "task-name-wrap") {
      return child;
    }
  }

  const wrap = doc.createElement("div");
  wrap.className = "au-task-name-wrap";
  wrap.dataset.auRole = "task-name-wrap";

  const mainSpan = doc.createElement("span");
  mainSpan.className = "au-task-name-main";
  mainSpan.dataset.auRole = "task-name-main";

  const existingNodes = Array.from(nameCell.childNodes || nameCell.children || []);
  for (const node of existingNodes) {
    mainSpan.appendChild(node);
  }

  wrap.appendChild(mainSpan);
  nameCell.appendChild(wrap);
  return wrap;
}

function applyLetterBar(letterCell, meta) {
  if (!letterCell) return;

  for (const cls of BAR_CLASSES) {
    letterCell.classList?.toggle(cls, meta?.barClass === cls);
  }

  if (meta) {
    if (letterCell.dataset) {
      letterCell.dataset.auTooltip = meta.title;
    }
    letterCell.setAttribute?.("data-au-tooltip", meta.title);
  } else {
    if (letterCell.dataset) {
      delete letterCell.dataset.auTooltip;
    }
    letterCell.removeAttribute?.("data-au-tooltip");
  }
}

function applyStatusBadge(nameCell, meta, doc = document) {
  if (!nameCell) return;
  const wrap = ensureTaskNameWrap(nameCell, doc);

  let badge = null;
  for (const child of wrap.children || []) {
    if (child.dataset?.auRole === "task-status-badge") {
      badge = child;
      break;
    }
  }

  if (!meta) {
    if (badge) {
      if (typeof badge.remove === "function") {
        badge.remove();
      } else {
        wrap.removeChild?.(badge);
      }
    }
    return;
  }

  if (!badge) {
    badge = doc.createElement("span");
    badge.dataset.auRole = "task-status-badge";
    wrap.appendChild(badge);
  }

  const expectedClassName = `label ${meta.labelClass} au-task-status-badge`;
  if (badge.className !== expectedClassName) {
    badge.className = expectedClassName;
  }
  if (badge.dataset.auTooltip !== meta.title) {
    badge.dataset.auTooltip = meta.title;
  }
  badge.setAttribute?.("data-au-tooltip", meta.title);
  if (badge.getAttribute?.("aria-label") !== meta.title) {
    badge.setAttribute?.("aria-label", meta.title);
  }
  if (badge.textContent !== meta.text) {
    badge.textContent = meta.text;
  }
}

export function applyTaskStatuses(taskRows, statuses, doc = document) {
  const tables = new Set();
  for (const { table } of taskRows) {
    if (table) tables.add(table);
  }

  for (const table of tables) {
    table.classList?.add("au-tasks-status-table");
    attachStatusTooltip(table, doc);
  }

  for (const { letterCell, nameCell, taskScreenName } of taskRows) {
    const meta = getVerdictBadgeMeta(statuses?.[taskScreenName]);
    applyLetterBar(letterCell, meta);
    applyStatusBadge(nameCell, meta, doc);
  }
}

/**
 * Displays per-task submission statuses on AtCoder's contest Tasks list page
 * (`/contests/<id>/tasks`) via a left-edge colored accent bar on the letter cell,
 * a right-aligned native AtCoder verdict badge inside the Task Name cell, and
 * instant Bootstrap hover tooltips.
 */
export async function mountTasksStatusFeature({ contestId, client, doc = document }) {
  const taskRows = findTaskRows(doc);
  if (taskRows.length === 0) return;

  const allowedTaskSet = new Set(taskRows.map((entry) => entry.taskScreenName));

  // Paint immediately from sessionStorage cache to avoid flicker on back-navigation
  const cacheEntry = client.readTasksStatusCacheEntry
    ? client.readTasksStatusCacheEntry(contestId)
    : null;
  const cachedStatuses = cacheEntry ? cacheEntry.statuses : client.readTasksStatusCache(contestId);
  const cachedSubmissions = cacheEntry?.submissions || null;
  if (cachedStatuses) {
    applyTaskStatuses(taskRows, cachedStatuses, doc);
  }

  // Use incremental watermark pagination when cached submissions have no pending verdicts
  const watermark =
    Array.isArray(cachedSubmissions) && cachedSubmissions.length > 0
      ? computeSubmissionWatermark(cachedSubmissions)
      : null;
  const incremental = Boolean(
    watermark &&
      !watermark.hasPendingVerdict &&
      (watermark.latestSubmissionId != null || watermark.latestTimestampMs != null)
  );

  // Always revalidate in the background so newly submitted solutions update right away
  const fetchedSubmissions = await client.fetchMyContestSubmissions(contestId, {
    stopAtSubmissionId: incremental ? watermark.latestSubmissionId : null,
    stopAtTimestampMs: incremental ? watermark.latestTimestampMs : null,
    stopWhen: (collected) =>
      areAllTasksAccepted(
        incremental ? mergeSubmissions(collected, cachedSubmissions) : collected,
        allowedTaskSet
      ),
  });
  if (!fetchedSubmissions) return;

  const effectiveSubmissions = incremental
    ? mergeSubmissions(fetchedSubmissions, cachedSubmissions)
    : fetchedSubmissions;
  const freshStatuses = computeTaskStatuses(effectiveSubmissions, allowedTaskSet);
  client.writeTasksStatusCache(contestId, freshStatuses, effectiveSubmissions);
  applyTaskStatuses(taskRows, freshStatuses, doc);
}
