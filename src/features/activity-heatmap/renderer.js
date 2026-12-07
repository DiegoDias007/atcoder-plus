import { positionRelativeTooltip } from "../../shared/dom.js";
import { LAST_YEAR_SELECTION, formatCellTooltip, getSelectableYears } from "./aggregate.js";

const CELL_SIZE = 11;
const CELL_GAP = 3;
const CELL_STEP = CELL_SIZE + CELL_GAP;
const LEFT_PAD = 28;
const TOP_PAD = 18;
const DAY_LABELS = [
  [1, "Mon"],
  [3, "Wed"],
  [5, "Fri"],
];

const formatCount = (v) =>
  v == null ? "-" : `${v.toLocaleString("en-US")} ${v === 1 ? "problem" : "problems"}`;

export function createActivityHeatmapView({ onYearChange, onRefresh, nowDate = new Date() } = {}) {
  const root = document.createElement("section");
  root.className = "au-activity-section";
  root.setAttribute("aria-label", "User activity history");
  root.innerHTML = `<div class="au-activity-heading-row">
    <h3 class="au-activity-heading">Activity</h3>
    <div class="au-activity-controls">
      <span class="au-activity-status text-muted"></span>
      <button type="button" class="btn btn-default btn-sm au-activity-refresh" title="Refresh activity data" aria-label="Refresh activity data"><span class="glyphicon glyphicon-refresh" aria-hidden="true"></span></button>
      <div class="btn-group au-activity-year-dropdown">
        <button type="button" class="btn btn-default btn-sm dropdown-toggle au-activity-year-btn" aria-haspopup="listbox" aria-expanded="false"><span class="au-activity-year-btn-label">Choose year</span><span class="caret au-activity-year-caret" aria-hidden="true"></span></button>
        <ul class="dropdown-menu dropdown-menu-right au-activity-year-menu" role="listbox" aria-label="Choose year"></ul>
      </div>
    </div>
  </div>
  <div class="panel panel-default au-activity-panel"><div class="panel-body au-activity-panel-body">
    <div class="au-activity-graph-wrap">
      <div class="au-activity-svg-scroll"></div>
      <div class="au-activity-tooltip" role="tooltip" hidden></div>
    </div>
    <div class="au-activity-error text-danger" hidden></div>
    <div class="au-activity-stats">
      <div class="au-activity-stat"><div class="au-activity-stat-value">-</div><div class="au-activity-stat-label">solved for all time</div></div>
      <div class="au-activity-stat"><div class="au-activity-stat-value">-</div><div class="au-activity-stat-label">solved for the last year</div></div>
      <div class="au-activity-stat"><div class="au-activity-stat-value">-</div><div class="au-activity-stat-label">solved for the last month</div></div>
    </div>
  </div></div>`;

  const q = (s) => root.querySelector(s);
  const statusText = q(".au-activity-status");
  const refreshBtn = q(".au-activity-refresh");
  const yearDropdown = q(".au-activity-year-dropdown");
  const yearBtn = q(".au-activity-year-btn");
  const yearBtnLabel = q(".au-activity-year-btn-label");
  const yearMenu = q(".au-activity-year-menu");
  const graphWrap = q(".au-activity-graph-wrap");
  const svgContainer = q(".au-activity-svg-scroll");
  const tooltip = q(".au-activity-tooltip");
  const errorBanner = q(".au-activity-error");
  const statVals = root.querySelectorAll(".au-activity-stat-value");
  const periodLabelEl = root.querySelectorAll(".au-activity-stat-label")[1];

  const options = [
    { value: LAST_YEAR_SELECTION, label: "Last year", buttonLabel: "Choose year" },
    ...getSelectableYears(nowDate).map((y) => ({
      value: String(y),
      label: String(y),
      buttonLabel: String(y),
    })),
  ];
  yearMenu.innerHTML = options
    .map(
      (o) =>
        `<li role="option" data-value="${o.value}"><a href="#" data-value="${o.value}">${o.label}</a></li>`
    )
    .join("");
  const menuItemByValue = new Map();
  yearMenu
    .querySelectorAll("li")
    .forEach((li, i) => menuItemByValue.set(options[i].value, { li, opt: options[i] }));

  const hideTooltip = () => {
    tooltip.hidden = true;
  };
  const showTooltip = (target) => {
    const text = target?.getAttribute?.("data-tooltip");
    if (!text) return hideTooltip();
    tooltip.textContent = text;
    tooltip.hidden = false;
    positionRelativeTooltip(tooltip, graphWrap, target, { pad: 0, gap: 8 });
  };
  const setOpen = (open) => {
    yearDropdown.classList.toggle("open", open);
    yearBtn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  const onDocClick = (e) => {
    if (!yearDropdown.contains(e.target)) setOpen(false);
  };
  const onDocKeyDown = (e) => {
    if (e.key === "Escape" && yearDropdown.classList.contains("open")) {
      setOpen(false);
      yearBtn.focus();
    }
  };

  refreshBtn.addEventListener("click", () => onRefresh?.());
  svgContainer.addEventListener("mouseover", (e) => {
    const rect = e.target?.closest?.("rect.au-activity-cell");
    if (rect) showTooltip(rect);
  });
  svgContainer.addEventListener("mouseout", (e) => {
    if (
      e.target?.closest?.("rect.au-activity-cell") &&
      !e.relatedTarget?.closest?.("rect.au-activity-cell")
    ) {
      hideTooltip();
    }
  });
  svgContainer.addEventListener("focusin", (e) => {
    const rect = e.target?.closest?.("rect.au-activity-cell");
    if (rect) showTooltip(rect);
  });
  svgContainer.addEventListener("focusout", hideTooltip);
  yearBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!yearDropdown.classList.contains("open"));
  });
  yearMenu.addEventListener("click", (e) => {
    const link = e.target?.closest?.("a[data-value]");
    if (!link) return;
    e.preventDefault();
    setOpen(false);
    const val = link.dataset.value;
    onYearChange?.(val === LAST_YEAR_SELECTION ? LAST_YEAR_SELECTION : Number.parseInt(val, 10));
  });
  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onDocKeyDown);

  let lastSvgKey = null;

  function render({ grid, stats, selection, loading = false, error = null, hasData = false }) {
    const selectedValue =
      selection === LAST_YEAR_SELECTION ? LAST_YEAR_SELECTION : String(selection);
    yearBtnLabel.textContent =
      menuItemByValue.get(selectedValue)?.opt.buttonLabel || String(selection);
    for (const [val, { li }] of menuItemByValue.entries()) {
      const active = val === selectedValue;
      li.classList.toggle("active", active);
      li.setAttribute("aria-selected", active ? "true" : "false");
    }

    refreshBtn.disabled = loading;
    refreshBtn.classList.toggle("is-loading", loading);
    statusText.textContent = loading ? "Loading..." : "";
    errorBanner.textContent = error || "";
    errorBanner.hidden = !error;

    const isSkeleton = loading && !hasData;
    const keyParts = [selectedValue, isSkeleton ? "1" : "0"];
    for (const week of grid.weeks) {
      for (const c of week) if (c && c.count > 0) keyParts.push(`${c.dateKey}:${c.count}`);
    }
    const svgKey = keyParts.join("|");

    if (svgKey !== lastSvgKey) {
      lastSvgKey = svgKey;
      const numWeeks = grid.weeks.length;
      const w = LEFT_PAD + Math.max(1, numWeeks) * CELL_STEP - CELL_GAP + 2;
      const h = TOP_PAD + 7 * CELL_STEP - CELL_GAP + 2;
      const parts = [
        `<svg class="au-activity-svg${isSkeleton ? " is-skeleton" : ""}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Daily solved problems calendar heatmap">`,
      ];
      for (const { col, label } of grid.monthLabels) {
        parts.push(
          `<text class="au-activity-axis-label" x="${LEFT_PAD + col * CELL_STEP}" y="11">${label}</text>`
        );
      }
      for (const [row, text] of DAY_LABELS) {
        parts.push(
          `<text class="au-activity-axis-label au-activity-day-label" x="${LEFT_PAD - 6}" y="${TOP_PAD + row * CELL_STEP + CELL_SIZE - 2}" text-anchor="end">${text}</text>`
        );
      }
      for (let col = 0; col < numWeeks; col++) {
        const x = LEFT_PAD + col * CELL_STEP;
        const days = grid.weeks[col];
        for (let row = 0; row < 7; row++) {
          const cell = days[row];
          if (!cell) continue;
          const cls = cell.isFuture
            ? "au-activity-cell au-activity-future"
            : `au-activity-cell au-activity-level-${cell.level}`;
          parts.push(
            `<rect class="${cls}" x="${x}" y="${TOP_PAD + row * CELL_STEP}" width="${CELL_SIZE}" height="${CELL_SIZE}" rx="2" ry="2" tabindex="0" data-date="${cell.dateKey}" data-count="${cell.count}" data-tooltip="${formatCellTooltip(cell)}"/>`
          );
        }
      }
      parts.push("</svg>");
      hideTooltip();
      svgContainer.innerHTML = parts.join("");
    }

    const placeholder = loading && !hasData;
    statVals[0].textContent =
      stats.allTimeSolved != null ? formatCount(stats.allTimeSolved) : placeholder ? "..." : "-";
    statVals[1].textContent = placeholder ? "..." : formatCount(stats.middleSolved);
    periodLabelEl.textContent = stats.middleLabel;
    statVals[2].textContent = placeholder ? "..." : formatCount(stats.lastMonthSolved);
  }

  return {
    root,
    render,
    destroy() {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onDocKeyDown);
      root.remove();
    },
  };
}
