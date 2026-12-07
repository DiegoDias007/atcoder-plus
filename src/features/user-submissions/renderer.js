import { el } from "../../shared/dom.js";
import {
  formatCodeSize,
  formatExecTime,
  formatScore,
  formatSubmissionTime,
  resolveProblemTitle,
} from "./filter.js";

const COLUMNS = [
  { key: "epoch_second", label: "Submission Time", sortable: true },
  { key: "task", label: "Task" },
  { key: "language", label: "Language" },
  { key: "point", label: "Score", sortable: true },
  { key: "length", label: "Code Size", sortable: true },
  { key: "result", label: "Status" },
  { key: "execution_time", label: "Exec Time", sortable: true },
  { key: "detail", label: "" },
];

const verdictClass = (r) =>
  r === "AC"
    ? "label label-success"
    : r === "WJ" || r === "WR"
      ? "label label-default"
      : "label label-warning";

function bindPager(wrap, onPageChange, onLoadOlder) {
  const [prevBtn, nextBtn] = wrap.querySelectorAll("button");
  const pageInfo = wrap.querySelector(".au-submissions-page-info");
  let page = 1;
  let canNext = false;
  let canOlder = false;
  prevBtn.addEventListener("click", () => !prevBtn.disabled && onPageChange(page - 1));
  nextBtn.addEventListener("click", () => {
    if (nextBtn.disabled) return;
    if (canNext) onPageChange(page + 1);
    else if (canOlder) onLoadOlder?.();
  });
  return (res, { hasMoreOlder = false, loading = false } = {}) => {
    page = res.page;
    canNext = res.hasNext;
    canOlder = hasMoreOlder;
    prevBtn.disabled = !res.hasPrev;
    nextBtn.disabled = loading || (!res.hasNext && !hasMoreOlder);
    pageInfo.textContent =
      res.totalItems > 0 ? `Page ${res.page} / ${res.totalPages}${hasMoreOlder ? "+" : ""}` : "";
    wrap.style.display = res.totalItems > 0 ? "" : "none";
  };
}

export function createUserSubmissionsView({
  doc = document,
  onSortChange,
  onPageChange,
  onLoadOlder,
  onRefresh,
} = {}) {
  const pagerHtml =
    '<div class="au-submissions-pager"><button type="button" class="btn btn-default btn-sm">&lt; Prev</button><span class="au-submissions-page-info"></span><button type="button" class="btn btn-default btn-sm">Next &gt;</button></div>';
  const thHtml = COLUMNS.map((c) =>
    c.sortable
      ? `<th><button type="button" class="au-submissions-sort-link" data-sort-key="${c.key}">${c.label}</button></th>`
      : `<th>${c.label}</th>`
  ).join("");

  const root = doc.createElement("div");
  root.className = "au-submissions-view";
  root.innerHTML = `<div class="au-submissions-header">
    <h2 class="au-submissions-title">Submissions</h2>
    <div class="au-submissions-header-right">
      <span class="au-submissions-meta"></span>
      <button type="button" class="btn btn-default btn-sm au-load-older" style="display:none">Load older</button>
      <button type="button" class="btn btn-default btn-sm au-refresh">Refresh</button>
    </div>
  </div>
  <div class="alert alert-warning au-submissions-error" style="display:none"></div>
  ${pagerHtml}
  <div class="panel panel-default"><div class="au-submissions-table-wrap">
    <table class="table table-bordered table-striped small au-submissions-table"><thead><tr>${thHtml}</tr></thead><tbody></tbody></table>
  </div></div>
  ${pagerHtml}`;

  const q = (s) => root.querySelector(s);
  const metaEl = q(".au-submissions-meta");
  const loadOlderBtn = q(".au-load-older");
  const refreshBtn = q(".au-refresh");
  const errorEl = q(".au-submissions-error");
  const tbody = q("tbody");
  const pagers = Array.from(root.querySelectorAll(".au-submissions-pager")).map((wrap) =>
    bindPager(
      wrap,
      (p) => onPageChange?.(p),
      () => onLoadOlder?.({ advancePage: true })
    )
  );

  loadOlderBtn.addEventListener("click", () => onLoadOlder?.());
  refreshBtn.addEventListener("click", () => onRefresh?.());

  const sortButtons = new Map();
  for (const btn of root.querySelectorAll(".au-submissions-sort-link")) {
    const key = btn.dataset.sortKey;
    const label = btn.textContent;
    btn.addEventListener("click", () => onSortChange?.(key));
    sortButtons.set(key, { btn, label });
  }

  function render({
    pageResult,
    totalAllCount = 0,
    hasMoreOlder = false,
    sort = { sortBy: "epoch_second", sortDir: "desc" },
    problemTitles = {},
    loading = false,
    error = null,
  }) {
    refreshBtn.disabled = loading;
    refreshBtn.textContent = loading ? "Loading..." : "Refresh";
    loadOlderBtn.style.display = hasMoreOlder ? "" : "none";
    loadOlderBtn.disabled = loading;
    metaEl.textContent =
      loading && totalAllCount === 0
        ? "Loading submissions..."
        : loading
          ? `Loaded ${totalAllCount.toLocaleString()} submissions (syncing...)`
          : `${totalAllCount.toLocaleString()}${hasMoreOlder ? "+" : ""} submissions loaded`;

    errorEl.style.display = error ? "" : "none";
    if (error) errorEl.textContent = error;

    for (const [key, { btn, label }] of sortButtons.entries()) {
      btn.textContent =
        sort.sortBy === key ? `${label} ${sort.sortDir === "asc" ? "▲" : "▼"}` : label;
    }
    for (const updatePager of pagers) updatePager(pageResult, { hasMoreOlder, loading });

    tbody.textContent = "";
    if (pageResult.items.length === 0) {
      tbody.appendChild(
        el(
          "tr",
          null,
          el(
            "td",
            {
              colSpan: COLUMNS.length,
              className: "au-submissions-empty",
              text: loading
                ? "Loading submissions from AtCoder Problems..."
                : "No submissions found.",
            },
            null,
            doc
          ),
          doc
        )
      );
      return;
    }

    const fragment = doc.createDocumentFragment();
    for (const s of pageResult.items) {
      const titleText = resolveProblemTitle(s.problem_id, problemTitles);
      const taskChild =
        s.contest_id && s.problem_id
          ? el(
              "a",
              {
                href: `/contests/${encodeURIComponent(s.contest_id)}/tasks/${encodeURIComponent(s.problem_id)}`,
                text: titleText,
              },
              null,
              doc
            )
          : titleText;
      const detailChild =
        s.contest_id && s.id != null
          ? el(
              "a",
              {
                href: `/contests/${encodeURIComponent(s.contest_id)}/submissions/${encodeURIComponent(String(s.id))}`,
                text: "Detail",
              },
              null,
              doc
            )
          : null;
      fragment.appendChild(
        el(
          "tr",
          null,
          [
            el(
              "td",
              { className: "au-submissions-cell-time", text: formatSubmissionTime(s.epoch_second) },
              null,
              doc
            ),
            el("td", null, taskChild, doc),
            el("td", { text: s.language || "-" }, null, doc),
            el(
              "td",
              { className: "au-submissions-cell-num", text: formatScore(s.point) },
              null,
              doc
            ),
            el(
              "td",
              { className: "au-submissions-cell-num", text: formatCodeSize(s.length) },
              null,
              doc
            ),
            el(
              "td",
              { className: "au-submissions-cell-center" },
              el("span", { className: verdictClass(s.result), text: s.result || "-" }, null, doc),
              doc
            ),
            el(
              "td",
              { className: "au-submissions-cell-num", text: formatExecTime(s.execution_time) },
              null,
              doc
            ),
            el("td", { className: "au-submissions-cell-center" }, detailChild, doc),
          ],
          doc
        )
      );
    }
    tbody.appendChild(fragment);
  }

  return { root, render };
}
