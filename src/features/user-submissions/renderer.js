import {
  formatCodeSize,
  formatExecTime,
  formatScore,
  formatSubmissionTime,
  resolveProblemTitle,
} from "./filter.js";

function verdictLabelClass(result) {
  if (result === "AC") return "label label-success";
  if (result === "WJ" || result === "WR") return "label label-default";
  return "label label-warning";
}

function createPager(doc, onPageChange, onLoadOlder) {
  const wrap = doc.createElement("div");
  wrap.className = "au-submissions-pager";

  const prevBtn = doc.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "btn btn-default btn-sm";
  prevBtn.textContent = "< Prev";

  const pageInfo = doc.createElement("span");
  pageInfo.className = "au-submissions-page-info";

  const nextBtn = doc.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "btn btn-default btn-sm";
  nextBtn.textContent = "Next >";

  let currentPage = 1;
  let canAdvanceLoaded = false;
  let canLoadOlder = false;
  prevBtn.addEventListener("click", () => {
    if (!prevBtn.disabled) onPageChange(currentPage - 1);
  });
  nextBtn.addEventListener("click", () => {
    if (nextBtn.disabled) return;
    if (canAdvanceLoaded) {
      onPageChange(currentPage + 1);
    } else if (canLoadOlder) {
      onLoadOlder?.();
    }
  });

  wrap.appendChild(prevBtn);
  wrap.appendChild(pageInfo);
  wrap.appendChild(nextBtn);

  return {
    root: wrap,
    update(
      { page, totalPages, hasPrev, hasNext, totalItems },
      { hasMoreOlder = false, loading = false } = {}
    ) {
      currentPage = page;
      canAdvanceLoaded = hasNext;
      canLoadOlder = hasMoreOlder;
      prevBtn.disabled = !hasPrev;
      nextBtn.disabled = loading || (!hasNext && !hasMoreOlder);
      pageInfo.textContent =
        totalItems > 0 ? `Page ${page} / ${totalPages}${hasMoreOlder ? "+" : ""}` : "";
      wrap.style.display = totalItems > 0 ? "" : "none";
    },
  };
}

/**
 * Create the AtCoder-native Submissions panel view.
 */
export function createUserSubmissionsView({
  doc = document,
  onSortChange,
  onPageChange,
  onLoadOlder,
  onRefresh,
} = {}) {
  const root = doc.createElement("div");
  root.className = "au-submissions-view";

  // Header row
  const header = doc.createElement("div");
  header.className = "au-submissions-header";

  const title = doc.createElement("h2");
  title.className = "au-submissions-title";
  title.textContent = "Submissions";

  const headerRight = doc.createElement("div");
  headerRight.className = "au-submissions-header-right";

  const metaEl = doc.createElement("span");
  metaEl.className = "au-submissions-meta";

  const loadOlderBtn = doc.createElement("button");
  loadOlderBtn.type = "button";
  loadOlderBtn.className = "btn btn-default btn-sm";
  loadOlderBtn.textContent = "Load older";
  loadOlderBtn.style.display = "none";
  loadOlderBtn.addEventListener("click", () => onLoadOlder?.());

  const refreshBtn = doc.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn btn-default btn-sm";
  refreshBtn.textContent = "Refresh";
  refreshBtn.addEventListener("click", () => onRefresh?.());

  headerRight.appendChild(metaEl);
  headerRight.appendChild(loadOlderBtn);
  headerRight.appendChild(refreshBtn);
  header.appendChild(title);
  header.appendChild(headerRight);
  root.appendChild(header);

  // Error banner
  const errorEl = doc.createElement("div");
  errorEl.className = "alert alert-warning au-submissions-error";
  errorEl.style.display = "none";
  root.appendChild(errorEl);

  // Top pager
  const topPager = createPager(
    doc,
    (p) => onPageChange?.(p),
    () => onLoadOlder?.({ advancePage: true })
  );
  root.appendChild(topPager.root);

  // Main native panel
  const panel = doc.createElement("div");
  panel.className = "panel panel-default";

  // Table
  const tableWrap = doc.createElement("div");
  tableWrap.className = "au-submissions-table-wrap";

  const table = doc.createElement("table");
  table.className = "table table-bordered table-striped small au-submissions-table";

  const thead = doc.createElement("thead");
  const headerRow = doc.createElement("tr");

  const columns = [
    { key: "epoch_second", label: "Submission Time", sortable: true },
    { key: "task", label: "Task", sortable: false },
    { key: "language", label: "Language", sortable: false },
    { key: "point", label: "Score", sortable: true },
    { key: "length", label: "Code Size", sortable: true },
    { key: "result", label: "Status", sortable: false },
    { key: "execution_time", label: "Exec Time", sortable: true },
    { key: "detail", label: "", sortable: false },
  ];

  const sortButtons = new Map();
  for (const col of columns) {
    const th = doc.createElement("th");
    if (col.sortable) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "au-submissions-sort-link";
      btn.textContent = col.label;
      btn.addEventListener("click", () => onSortChange?.(col.key));
      sortButtons.set(col.key, { btn, label: col.label });
      th.appendChild(btn);
    } else {
      th.textContent = col.label;
    }
    headerRow.appendChild(th);
  }
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = doc.createElement("tbody");
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  panel.appendChild(tableWrap);
  root.appendChild(panel);

  // Bottom pager
  const bottomPager = createPager(
    doc,
    (p) => onPageChange?.(p),
    () => onLoadOlder?.({ advancePage: true })
  );
  root.appendChild(bottomPager.root);

  function render({
    pageResult,
    totalAllCount = 0,
    hasMoreOlder = false,
    sort = { sortBy: "epoch_second", sortDir: "desc" },
    problemTitles = {},
    loading = false,
    error = null,
  }) {
    // Update refresh & load older buttons + meta
    refreshBtn.disabled = loading;
    refreshBtn.textContent = loading ? "Loading..." : "Refresh";
    loadOlderBtn.style.display = hasMoreOlder ? "" : "none";
    loadOlderBtn.disabled = loading;

    if (loading && totalAllCount === 0) {
      metaEl.textContent = "Loading submissions...";
    } else if (loading) {
      metaEl.textContent = `Loaded ${totalAllCount.toLocaleString()} submissions (syncing...)`;
    } else {
      metaEl.textContent = `${totalAllCount.toLocaleString()}${hasMoreOlder ? "+" : ""} submissions loaded`;
    }

    // Error banner
    if (error) {
      errorEl.textContent = error;
      errorEl.style.display = "";
    } else {
      errorEl.style.display = "none";
    }

    // Sync sort indicators
    for (const [key, { btn, label }] of sortButtons.entries()) {
      if (sort.sortBy === key) {
        btn.textContent = `${label} ${sort.sortDir === "asc" ? "▲" : "▼"}`;
      } else {
        btn.textContent = label;
      }
    }

    // Update pagers
    topPager.update(pageResult, { hasMoreOlder, loading });
    bottomPager.update(pageResult, { hasMoreOlder, loading });

    // Render rows
    tbody.textContent = "";
    if (pageResult.items.length === 0) {
      const tr = doc.createElement("tr");
      const td = doc.createElement("td");
      td.colSpan = columns.length;
      td.className = "au-submissions-empty";
      td.textContent = loading
        ? "Loading submissions from AtCoder Problems..."
        : "No submissions found.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    const fragment = doc.createDocumentFragment();
    for (const sub of pageResult.items) {
      const tr = doc.createElement("tr");

      // Submission Time
      const timeTd = doc.createElement("td");
      timeTd.className = "au-submissions-cell-time";
      timeTd.textContent = formatSubmissionTime(sub.epoch_second);
      tr.appendChild(timeTd);

      // Task
      const taskTd = doc.createElement("td");
      if (sub.contest_id && sub.problem_id) {
        const taskLink = doc.createElement("a");
        taskLink.href = `/contests/${encodeURIComponent(sub.contest_id)}/tasks/${encodeURIComponent(sub.problem_id)}`;
        taskLink.textContent = resolveProblemTitle(sub.problem_id, problemTitles);
        taskTd.appendChild(taskLink);
      } else {
        taskTd.textContent = resolveProblemTitle(sub.problem_id, problemTitles);
      }
      tr.appendChild(taskTd);

      // Language
      const langTd = doc.createElement("td");
      langTd.textContent = sub.language || "-";
      tr.appendChild(langTd);

      // Score
      const scoreTd = doc.createElement("td");
      scoreTd.className = "au-submissions-cell-num";
      scoreTd.textContent = formatScore(sub.point);
      tr.appendChild(scoreTd);

      // Code Size
      const sizeTd = doc.createElement("td");
      sizeTd.className = "au-submissions-cell-num";
      sizeTd.textContent = formatCodeSize(sub.length);
      tr.appendChild(sizeTd);

      // Status
      const statusTd = doc.createElement("td");
      statusTd.className = "au-submissions-cell-center";
      const badge = doc.createElement("span");
      badge.className = verdictLabelClass(sub.result);
      badge.textContent = sub.result || "-";
      statusTd.appendChild(badge);
      tr.appendChild(statusTd);

      // Exec Time
      const execTd = doc.createElement("td");
      execTd.className = "au-submissions-cell-num";
      execTd.textContent = formatExecTime(sub.execution_time);
      tr.appendChild(execTd);

      // Detail
      const detailTd = doc.createElement("td");
      detailTd.className = "au-submissions-cell-center";
      if (sub.contest_id && sub.id != null) {
        const detailLink = doc.createElement("a");
        detailLink.href = `/contests/${encodeURIComponent(sub.contest_id)}/submissions/${encodeURIComponent(String(sub.id))}`;
        detailLink.textContent = "Detail";
        detailTd.appendChild(detailLink);
      }
      tr.appendChild(detailTd);

      fragment.appendChild(tr);
    }

    tbody.appendChild(fragment);
  }

  return {
    root,
    render,
  };
}
