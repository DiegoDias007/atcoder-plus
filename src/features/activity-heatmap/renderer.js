import { LAST_YEAR_SELECTION, formatCellTooltip, getSelectableYears } from "./aggregate.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const CELL_SIZE = 11;
const CELL_GAP = 3;
const CELL_STEP = CELL_SIZE + CELL_GAP;
const LEFT_PAD = 28;
const TOP_PAD = 18;
const BOTTOM_PAD = 2;

const DAY_LABELS = [
  { row: 1, text: "Mon" },
  { row: 3, text: "Wed" },
  { row: 5, text: "Fri" },
];

const LEGEND_TITLES = ["0 problems", "1 problem", "2-3 problems", "4-6 problems", "7+ problems"];

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function formatProblemCount(value) {
  if (value == null) return "-";
  const noun = value === 1 ? "problem" : "problems";
  return `${value.toLocaleString("en-US")} ${noun}`;
}

/**
 * Create the AtCoder-styled Activity heatmap view component.
 * Returns `{ root, render, destroy }`.
 */
export function createActivityHeatmapView({ onYearChange, onRefresh, nowDate = new Date() } = {}) {
  const root = document.createElement("section");
  root.className = "au-activity-section";
  root.setAttribute("aria-label", "User activity history");

  const headingRow = document.createElement("div");
  headingRow.className = "au-activity-heading-row";

  const heading = document.createElement("h3");
  heading.className = "au-activity-heading";
  heading.textContent = "Activity";

  const controls = document.createElement("div");
  controls.className = "au-activity-controls";

  const statusText = document.createElement("span");
  statusText.className = "au-activity-status text-muted";

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn btn-default btn-sm au-activity-refresh";
  refreshBtn.title = "Refresh activity data";
  refreshBtn.setAttribute("aria-label", "Refresh activity data");
  refreshBtn.innerHTML = '<span class="glyphicon glyphicon-refresh" aria-hidden="true"></span>';

  const yearDropdown = document.createElement("div");
  yearDropdown.className = "btn-group au-activity-year-dropdown";

  const yearBtn = document.createElement("button");
  yearBtn.type = "button";
  yearBtn.className = "btn btn-default btn-sm dropdown-toggle au-activity-year-btn";
  yearBtn.setAttribute("aria-haspopup", "listbox");
  yearBtn.setAttribute("aria-expanded", "false");

  const yearBtnLabel = document.createElement("span");
  yearBtnLabel.className = "au-activity-year-btn-label";
  yearBtnLabel.textContent = "Choose year";

  const yearBtnCaret = document.createElement("span");
  yearBtnCaret.className = "caret au-activity-year-caret";
  yearBtnCaret.setAttribute("aria-hidden", "true");

  yearBtn.append(yearBtnLabel, yearBtnCaret);

  const yearMenu = document.createElement("ul");
  yearMenu.className = "dropdown-menu dropdown-menu-right au-activity-year-menu";
  yearMenu.setAttribute("role", "listbox");
  yearMenu.setAttribute("aria-label", "Choose year");

  const selectableOptions = [
    { value: LAST_YEAR_SELECTION, label: "Last year", buttonLabel: "Choose year" },
    ...getSelectableYears(nowDate).map((year) => ({
      value: String(year),
      label: String(year),
      buttonLabel: String(year),
    })),
  ];

  const menuItemByValue = new Map();
  for (const opt of selectableOptions) {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.dataset.value = opt.value;
    const link = document.createElement("a");
    link.href = "#";
    link.textContent = opt.label;
    link.dataset.value = opt.value;
    li.appendChild(link);
    yearMenu.appendChild(li);
    menuItemByValue.set(opt.value, { li, opt });
  }

  yearDropdown.append(yearBtn, yearMenu);
  controls.append(statusText, refreshBtn, yearDropdown);
  headingRow.append(heading, controls);

  const panel = document.createElement("div");
  panel.className = "panel panel-default au-activity-panel";

  const panelBody = document.createElement("div");
  panelBody.className = "panel-body au-activity-panel-body";

  const graphWrap = document.createElement("div");
  graphWrap.className = "au-activity-graph-wrap";

  const tooltip = document.createElement("div");
  tooltip.className = "au-activity-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;

  const svgContainer = document.createElement("div");
  svgContainer.className = "au-activity-svg-scroll";

  graphWrap.append(svgContainer, tooltip);

  const legendRow = document.createElement("div");
  legendRow.className = "au-activity-legend-row";

  const errorBanner = document.createElement("span");
  errorBanner.className = "au-activity-error text-danger";
  errorBanner.hidden = true;

  const legend = document.createElement("div");
  legend.className = "au-activity-legend text-muted";

  const lessLabel = document.createElement("span");
  lessLabel.textContent = "Less";
  legend.appendChild(lessLabel);

  for (let level = 0; level <= 4; level++) {
    const swatch = document.createElement("span");
    swatch.className = `au-activity-swatch au-activity-level-${level}`;
    swatch.title = LEGEND_TITLES[level];
    legend.appendChild(swatch);
  }

  const moreLabel = document.createElement("span");
  moreLabel.textContent = "More";
  legend.appendChild(moreLabel);

  legendRow.append(errorBanner, legend);

  const statsGrid = document.createElement("div");
  statsGrid.className = "au-activity-stats";

  function makeStatBlock() {
    const item = document.createElement("div");
    item.className = "au-activity-stat";
    const valueEl = document.createElement("div");
    valueEl.className = "au-activity-stat-value";
    valueEl.textContent = "-";
    const labelEl = document.createElement("div");
    labelEl.className = "au-activity-stat-label";
    item.append(valueEl, labelEl);
    return { item, valueEl, labelEl };
  }

  const allTimeStat = makeStatBlock();
  allTimeStat.labelEl.textContent = "solved for all time";
  const periodStat = makeStatBlock();
  periodStat.labelEl.textContent = "solved for the last year";
  const lastMonthStat = makeStatBlock();
  lastMonthStat.labelEl.textContent = "solved for the last month";

  statsGrid.append(allTimeStat.item, periodStat.item, lastMonthStat.item);

  panelBody.append(graphWrap, legendRow, statsGrid);
  panel.appendChild(panelBody);
  root.append(headingRow, panel);

  function hideTooltip() {
    tooltip.hidden = true;
  }

  function showTooltipForTarget(target) {
    const text = target?.getAttribute?.("data-tooltip");
    if (!text) {
      hideTooltip();
      return;
    }

    tooltip.textContent = text;
    tooltip.hidden = false;

    const wrapRect = graphWrap.getBoundingClientRect();
    const cellRect = target.getBoundingClientRect();
    const tipWidth = tooltip.offsetWidth;
    const tipHeight = tooltip.offsetHeight;

    const rawLeft = cellRect.left - wrapRect.left + cellRect.width / 2 - tipWidth / 2;
    const maxLeft = Math.max(0, wrapRect.width - tipWidth);
    const clampedLeft = Math.min(Math.max(0, rawLeft), maxLeft);
    const aboveTop = cellRect.top - wrapRect.top - tipHeight - 8;
    const top = aboveTop >= 0 ? aboveTop : cellRect.bottom - wrapRect.top + 8;

    tooltip.style.left = `${Math.round(clampedLeft)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  }

  function handlePointerOver(event) {
    const rect = event.target?.closest?.("rect.au-activity-cell");
    if (rect) {
      showTooltipForTarget(rect);
    }
  }

  function handlePointerOut(event) {
    const rect = event.target?.closest?.("rect.au-activity-cell");
    if (!rect) return;
    const related = event.relatedTarget?.closest?.("rect.au-activity-cell");
    if (!related) {
      hideTooltip();
    }
  }

  function handleFocusIn(event) {
    const rect = event.target?.closest?.("rect.au-activity-cell");
    if (rect) {
      showTooltipForTarget(rect);
    }
  }

  function handleFocusOut() {
    hideTooltip();
  }

  function setDropdownOpen(open) {
    yearDropdown.classList.toggle("open", open);
    yearBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function handleYearBtnClick(event) {
    event.preventDefault();
    event.stopPropagation();
    setDropdownOpen(!yearDropdown.classList.contains("open"));
  }

  function handleYearMenuClick(event) {
    const link = event.target?.closest?.("a[data-value]");
    if (!link) return;
    event.preventDefault();
    const val = link.dataset.value;
    setDropdownOpen(false);
    const selection = val === LAST_YEAR_SELECTION ? LAST_YEAR_SELECTION : Number.parseInt(val, 10);
    onYearChange?.(selection);
  }

  function handleDocumentClick(event) {
    if (!yearDropdown.contains(event.target)) {
      setDropdownOpen(false);
    }
  }

  function handleDocumentKeyDown(event) {
    if (event.key === "Escape" && yearDropdown.classList.contains("open")) {
      setDropdownOpen(false);
      yearBtn.focus();
    }
  }

  function handleRefreshClick() {
    onRefresh?.();
  }

  svgContainer.addEventListener("mouseover", handlePointerOver);
  svgContainer.addEventListener("mouseout", handlePointerOut);
  svgContainer.addEventListener("focusin", handleFocusIn);
  svgContainer.addEventListener("focusout", handleFocusOut);
  yearBtn.addEventListener("click", handleYearBtnClick);
  yearMenu.addEventListener("click", handleYearMenuClick);
  document.addEventListener("click", handleDocumentClick);
  document.addEventListener("keydown", handleDocumentKeyDown);
  refreshBtn.addEventListener("click", handleRefreshClick);

  function render({ grid, stats, selection, loading = false, error = null, hasData = false }) {
    const selectedValue =
      selection === LAST_YEAR_SELECTION ? LAST_YEAR_SELECTION : String(selection);
    const selectedEntry = menuItemByValue.get(selectedValue);
    yearBtnLabel.textContent = selectedEntry ? selectedEntry.opt.buttonLabel : String(selection);
    for (const [val, { li }] of menuItemByValue.entries()) {
      const isSelected = val === selectedValue;
      li.classList.toggle("active", isSelected);
      li.setAttribute("aria-selected", isSelected ? "true" : "false");
    }

    refreshBtn.disabled = loading;
    refreshBtn.classList.toggle("is-loading", loading);
    statusText.textContent = loading ? "Loading..." : "";

    if (error) {
      errorBanner.textContent = error;
      errorBanner.hidden = false;
    } else {
      errorBanner.textContent = "";
      errorBanner.hidden = true;
    }

    // Build SVG heatmap
    const numWeeks = grid.weeks.length;
    const svgWidth = LEFT_PAD + Math.max(1, numWeeks) * CELL_STEP - CELL_GAP + 2;
    const svgHeight = TOP_PAD + 7 * CELL_STEP - CELL_GAP + BOTTOM_PAD;

    const svg = createSvgElement("svg", {
      class: `au-activity-svg${loading && !hasData ? " is-skeleton" : ""}`,
      viewBox: `0 0 ${svgWidth} ${svgHeight}`,
      role: "img",
      "aria-label": "Daily solved problems calendar heatmap",
    });

    for (const { col, label } of grid.monthLabels) {
      const text = createSvgElement("text", {
        class: "au-activity-axis-label",
        x: LEFT_PAD + col * CELL_STEP,
        y: 11,
      });
      text.textContent = label;
      svg.appendChild(text);
    }

    for (const { row, text: dayText } of DAY_LABELS) {
      const text = createSvgElement("text", {
        class: "au-activity-axis-label au-activity-day-label",
        x: LEFT_PAD - 6,
        y: TOP_PAD + row * CELL_STEP + CELL_SIZE - 2,
        "text-anchor": "end",
      });
      text.textContent = dayText;
      svg.appendChild(text);
    }

    for (let col = 0; col < numWeeks; col++) {
      const days = grid.weeks[col];
      for (let row = 0; row < 7; row++) {
        const cell = days[row];
        if (!cell) continue;

        const levelClass = cell.isFuture
          ? "au-activity-cell au-activity-future"
          : `au-activity-cell au-activity-level-${cell.level}`;

        const rect = createSvgElement("rect", {
          class: levelClass,
          x: LEFT_PAD + col * CELL_STEP,
          y: TOP_PAD + row * CELL_STEP,
          width: CELL_SIZE,
          height: CELL_SIZE,
          rx: 2,
          ry: 2,
          tabindex: 0,
          "data-date": cell.dateKey,
          "data-count": cell.count,
          "data-tooltip": formatCellTooltip(cell),
        });
        svg.appendChild(rect);
      }
    }

    hideTooltip();
    svgContainer.replaceChildren(svg);

    // Update summary stats
    const showPlaceholders = loading && !hasData;
    allTimeStat.valueEl.textContent =
      stats.allTimeSolved != null
        ? formatProblemCount(stats.allTimeSolved)
        : showPlaceholders
          ? "..."
          : "-";
    periodStat.valueEl.textContent = showPlaceholders
      ? "..."
      : formatProblemCount(stats.middleSolved);
    periodStat.labelEl.textContent = stats.middleLabel;
    lastMonthStat.valueEl.textContent = showPlaceholders
      ? "..."
      : formatProblemCount(stats.lastMonthSolved);
  }

  function destroy() {
    svgContainer.removeEventListener("mouseover", handlePointerOver);
    svgContainer.removeEventListener("mouseout", handlePointerOut);
    svgContainer.removeEventListener("focusin", handleFocusIn);
    svgContainer.removeEventListener("focusout", handleFocusOut);
    yearBtn.removeEventListener("click", handleYearBtnClick);
    yearMenu.removeEventListener("click", handleYearMenuClick);
    document.removeEventListener("click", handleDocumentClick);
    document.removeEventListener("keydown", handleDocumentKeyDown);
    refreshBtn.removeEventListener("click", handleRefreshClick);
    root.remove();
  }

  return {
    root,
    render,
    destroy,
  };
}
