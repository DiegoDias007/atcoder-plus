import { computeSubmissionWatermark, mergeSubmissions } from "../../atcoder/client.js";
import { extractTaskScreenName } from "../../atcoder/parsers.js";
import { areAllTasksAccepted, computeTaskStatuses, getVerdictBadgeMeta } from "./status.js";

const BAR_CLASSES = ["au-task-bar-ac", "au-task-bar-warn", "au-task-bar-pending"];
const MARGIN = 8;
const TOP_CLEARANCE = 56;
const ARROW_INSET = 10;

function getOrCreateTooltip(doc) {
  if (!doc?.body || typeof doc.createElement !== "function") return null;
  let el = doc.getElementById?.("au-task-status-tooltip") || null;
  if (el)
    return {
      el,
      arrow: el.querySelector(".tooltip-arrow"),
      inner: el.querySelector(".tooltip-inner"),
    };

  el = doc.createElement("div");
  el.id = "au-task-status-tooltip";
  el.className = "tooltip top fade au-task-status-tooltip";
  el.setAttribute?.("role", "tooltip");
  el.style.position = "fixed";
  el.style.display = "none";
  const arrow = doc.createElement("div");
  arrow.className = "tooltip-arrow";
  const inner = doc.createElement("div");
  inner.className = "tooltip-inner";
  el.appendChild(arrow);
  el.appendChild(inner);
  doc.body.appendChild(el);
  return { el, arrow, inner };
}

function attachStatusTooltip(table, doc) {
  if (
    !table ||
    typeof table.addEventListener !== "function" ||
    table.dataset?.auStatusTooltipBound === "1"
  )
    return;
  const tip = getOrCreateTooltip(doc);
  if (!tip?.inner || !tip.arrow) return;
  if (table.dataset) table.dataset.auStatusTooltipBound = "1";

  let activeTarget = null;
  const hide = () => {
    activeTarget = null;
    tip.el.className = "tooltip top fade au-task-status-tooltip";
    tip.el.style.display = "none";
  };
  const show = (target) => {
    const text = target?.dataset?.auTooltip;
    if (!text) return hide();
    activeTarget = target;
    tip.inner.textContent = text;
    tip.el.className = "tooltip top fade au-task-status-tooltip";
    tip.el.style.left = "0px";
    tip.el.style.top = "0px";
    tip.el.style.display = "block";

    const tRect = target.getBoundingClientRect();
    const tipRect = tip.el.getBoundingClientRect();
    const vw = doc.defaultView?.innerWidth || 1024;
    const cx = tRect.left + tRect.width / 2;
    const left = Math.min(
      Math.max(MARGIN, cx - tipRect.width / 2),
      Math.max(MARGIN, vw - tipRect.width - MARGIN)
    );
    const above = tRect.top - tipRect.height >= TOP_CLEARANCE;
    const top = above ? tRect.top - tipRect.height : tRect.bottom;
    const arrowX = Math.min(
      Math.max(ARROW_INSET, cx - left),
      Math.max(ARROW_INSET, tipRect.width - ARROW_INSET)
    );

    tip.el.className = `tooltip ${above ? "top" : "bottom"} fade in au-task-status-tooltip`;
    tip.el.style.left = `${Math.round(left)}px`;
    tip.el.style.top = `${Math.round(top)}px`;
    tip.arrow.style.left = `${Math.round(arrowX)}px`;
  };

  table.addEventListener("mouseover", (e) => {
    const target = e.target?.closest?.("[data-au-tooltip]");
    if (target && target !== activeTarget) show(target);
  });
  table.addEventListener("mouseout", (e) => {
    if (
      activeTarget &&
      e.target?.closest?.("[data-au-tooltip]") === activeTarget &&
      e.relatedTarget?.closest?.("[data-au-tooltip]") !== activeTarget
    ) {
      hide();
    }
  });
  doc.defaultView?.addEventListener?.("scroll", () => activeTarget && hide(), { passive: true });
}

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
  for (const node of Array.from(nameCell.childNodes || nameCell.children || []))
    mainSpan.appendChild(node);
  wrap.appendChild(mainSpan);
  nameCell.appendChild(wrap);
  return wrap;
}

export function applyTaskStatuses(taskRows, statuses, doc = document) {
  const tables = new Set();
  for (const { table } of taskRows) if (table) tables.add(table);
  for (const table of tables) {
    table.classList?.add("au-tasks-status-table");
    attachStatusTooltip(table, doc);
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
    const cls = `label ${meta.labelClass} au-task-status-badge`;
    if (badge.className !== cls) badge.className = cls;
    if (badge.dataset.auTooltip !== meta.title) badge.dataset.auTooltip = meta.title;
    badge.setAttribute?.("data-au-tooltip", meta.title);
    if (badge.getAttribute?.("aria-label") !== meta.title)
      badge.setAttribute?.("aria-label", meta.title);
    if (badge.textContent !== meta.text) badge.textContent = meta.text;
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
