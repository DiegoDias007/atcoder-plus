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

function createPager(doc, onPageChange, onLoadOlder) {
  let currentPage = 1;
  let canAdvance = false;
  let canLoadOlder = false;
  const prevBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm",
      text: "< Prev",
      on: { click: () => !prevBtn.disabled && onPageChange(currentPage - 1) },
    },
    null,
    doc
  );
  const pageInfo = el("span", { className: "au-submissions-page-info" }, null, doc);
  const nextBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm",
      text: "Next >",
      on: {
        click: () => {
          if (nextBtn.disabled) return;
          if (canAdvance) onPageChange(currentPage + 1);
          else if (canLoadOlder) onLoadOlder?.();
        },
      },
    },
    null,
    doc
  );
  const root = el("div", { className: "au-submissions-pager" }, [prevBtn, pageInfo, nextBtn], doc);

  return {
    root,
    update(
      { page, totalPages, hasPrev, hasNext, totalItems },
      { hasMoreOlder = false, loading = false } = {}
    ) {
      currentPage = page;
      canAdvance = hasNext;
      canLoadOlder = hasMoreOlder;
      prevBtn.disabled = !hasPrev;
      nextBtn.disabled = loading || (!hasNext && !hasMoreOlder);
      pageInfo.textContent =
        totalItems > 0 ? `Page ${page} / ${totalPages}${hasMoreOlder ? "+" : ""}` : "";
      root.style.display = totalItems > 0 ? "" : "none";
    },
  };
}

export function createUserSubmissionsView({
  doc = document,
  onSortChange,
  onPageChange,
  onLoadOlder,
  onRefresh,
} = {}) {
  const metaEl = el("span", { className: "au-submissions-meta" }, null, doc);
  const loadOlderBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm",
      text: "Load older",
      style: { display: "none" },
      on: { click: () => onLoadOlder?.() },
    },
    null,
    doc
  );
  const refreshBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm",
      text: "Refresh",
      on: { click: () => onRefresh?.() },
    },
    null,
    doc
  );
  const errorEl = el(
    "div",
    { className: "alert alert-warning au-submissions-error", style: { display: "none" } },
    null,
    doc
  );

  const makePager = () =>
    createPager(
      doc,
      (p) => onPageChange?.(p),
      () => onLoadOlder?.({ advancePage: true })
    );
  const topPager = makePager();
  const bottomPager = makePager();

  const sortButtons = new Map();
  const headerRow = el(
    "tr",
    null,
    COLUMNS.map((col) => {
      if (!col.sortable) return el("th", { text: col.label }, null, doc);
      const btn = el(
        "button",
        {
          type: "button",
          className: "au-submissions-sort-link",
          text: col.label,
          on: { click: () => onSortChange?.(col.key) },
        },
        null,
        doc
      );
      sortButtons.set(col.key, { btn, label: col.label });
      return el("th", null, btn, doc);
    }),
    doc
  );
  const tbody = el("tbody", null, null, doc);

  const root = el(
    "div",
    { className: "au-submissions-view" },
    [
      el(
        "div",
        { className: "au-submissions-header" },
        [
          el("h2", { className: "au-submissions-title", text: "Submissions" }, null, doc),
          el(
            "div",
            { className: "au-submissions-header-right" },
            [metaEl, loadOlderBtn, refreshBtn],
            doc
          ),
        ],
        doc
      ),
      errorEl,
      topPager.root,
      el(
        "div",
        { className: "panel panel-default" },
        el(
          "div",
          { className: "au-submissions-table-wrap" },
          el(
            "table",
            { className: "table table-bordered table-striped small au-submissions-table" },
            [el("thead", null, headerRow, doc), tbody],
            doc
          ),
          doc
        ),
        doc
      ),
      bottomPager.root,
    ],
    doc
  );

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

    topPager.update(pageResult, { hasMoreOlder, loading });
    bottomPager.update(pageResult, { hasMoreOlder, loading });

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
    for (const sub of pageResult.items) {
      const titleText = resolveProblemTitle(sub.problem_id, problemTitles);
      const taskChild =
        sub.contest_id && sub.problem_id
          ? el(
              "a",
              {
                href: `/contests/${encodeURIComponent(sub.contest_id)}/tasks/${encodeURIComponent(sub.problem_id)}`,
                text: titleText,
              },
              null,
              doc
            )
          : titleText;
      const detailChild =
        sub.contest_id && sub.id != null
          ? el(
              "a",
              {
                href: `/contests/${encodeURIComponent(sub.contest_id)}/submissions/${encodeURIComponent(String(sub.id))}`,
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
              {
                className: "au-submissions-cell-time",
                text: formatSubmissionTime(sub.epoch_second),
              },
              null,
              doc
            ),
            el("td", null, taskChild, doc),
            el("td", { text: sub.language || "-" }, null, doc),
            el(
              "td",
              { className: "au-submissions-cell-num", text: formatScore(sub.point) },
              null,
              doc
            ),
            el(
              "td",
              { className: "au-submissions-cell-num", text: formatCodeSize(sub.length) },
              null,
              doc
            ),
            el(
              "td",
              { className: "au-submissions-cell-center" },
              el(
                "span",
                { className: verdictClass(sub.result), text: sub.result || "-" },
                null,
                doc
              ),
              doc
            ),
            el(
              "td",
              { className: "au-submissions-cell-num", text: formatExecTime(sub.execution_time) },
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
