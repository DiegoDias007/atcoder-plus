import { el, positionRelativeTooltip, svgEl } from "../../shared/dom.js";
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
  const statusText = el("span", { className: "au-activity-status text-muted" });
  const refreshBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm au-activity-refresh",
      title: "Refresh activity data",
      "aria-label": "Refresh activity data",
      on: { click: () => onRefresh?.() },
    },
    el("span", { className: "glyphicon glyphicon-refresh", "aria-hidden": "true" })
  );

  const yearBtnLabel = el("span", { className: "au-activity-year-btn-label", text: "Choose year" });
  const yearBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm dropdown-toggle au-activity-year-btn",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
    },
    [yearBtnLabel, el("span", { className: "caret au-activity-year-caret", "aria-hidden": "true" })]
  );

  const options = [
    { value: LAST_YEAR_SELECTION, label: "Last year", buttonLabel: "Choose year" },
    ...getSelectableYears(nowDate).map((y) => ({
      value: String(y),
      label: String(y),
      buttonLabel: String(y),
    })),
  ];
  const menuItemByValue = new Map();
  const yearMenu = el(
    "ul",
    {
      className: "dropdown-menu dropdown-menu-right au-activity-year-menu",
      role: "listbox",
      "aria-label": "Choose year",
    },
    options.map((opt) => {
      const li = el(
        "li",
        { role: "option", dataset: { value: opt.value } },
        el("a", { href: "#", text: opt.label, dataset: { value: opt.value } })
      );
      menuItemByValue.set(opt.value, { li, opt });
      return li;
    })
  );

  const yearDropdown = el("div", { className: "btn-group au-activity-year-dropdown" }, [
    yearBtn,
    yearMenu,
  ]);
  const tooltip = el("div", { className: "au-activity-tooltip", role: "tooltip", hidden: true });
  const svgContainer = el("div", { className: "au-activity-svg-scroll" });
  const graphWrap = el("div", { className: "au-activity-graph-wrap" }, [svgContainer, tooltip]);
  const errorBanner = el("div", { className: "au-activity-error text-danger", hidden: true });

  const makeStat = (label) => {
    const valueEl = el("div", { className: "au-activity-stat-value", text: "-" });
    const labelEl = el("div", { className: "au-activity-stat-label", text: label });
    return {
      item: el("div", { className: "au-activity-stat" }, [valueEl, labelEl]),
      valueEl,
      labelEl,
    };
  };
  const allTimeStat = makeStat("solved for all time");
  const periodStat = makeStat("solved for the last year");
  const lastMonthStat = makeStat("solved for the last month");

  const root = el(
    "section",
    { className: "au-activity-section", "aria-label": "User activity history" },
    [
      el("div", { className: "au-activity-heading-row" }, [
        el("h3", { className: "au-activity-heading", text: "Activity" }),
        el("div", { className: "au-activity-controls" }, [statusText, refreshBtn, yearDropdown]),
      ]),
      el(
        "div",
        { className: "panel panel-default au-activity-panel" },
        el("div", { className: "panel-body au-activity-panel-body" }, [
          graphWrap,
          errorBanner,
          el("div", { className: "au-activity-stats" }, [
            allTimeStat.item,
            periodStat.item,
            lastMonthStat.item,
          ]),
        ])
      ),
    ]
  );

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

  const onPointerOver = (e) => {
    const rect = e.target?.closest?.("rect.au-activity-cell");
    if (rect) showTooltip(rect);
  };
  const onPointerOut = (e) => {
    if (
      e.target?.closest?.("rect.au-activity-cell") &&
      !e.relatedTarget?.closest?.("rect.au-activity-cell")
    ) {
      hideTooltip();
    }
  };
  const setOpen = (open) => {
    yearDropdown.classList.toggle("open", open);
    yearBtn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  const onYearBtnClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!yearDropdown.classList.contains("open"));
  };
  const onYearMenuClick = (e) => {
    const link = e.target?.closest?.("a[data-value]");
    if (!link) return;
    e.preventDefault();
    setOpen(false);
    const val = link.dataset.value;
    onYearChange?.(val === LAST_YEAR_SELECTION ? LAST_YEAR_SELECTION : Number.parseInt(val, 10));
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

  svgContainer.addEventListener("mouseover", onPointerOver);
  svgContainer.addEventListener("mouseout", onPointerOut);
  svgContainer.addEventListener("focusin", onPointerOver);
  svgContainer.addEventListener("focusout", hideTooltip);
  yearBtn.addEventListener("click", onYearBtnClick);
  yearMenu.addEventListener("click", onYearMenuClick);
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
    const svgParts = [selectedValue, isSkeleton ? "1" : "0"];
    for (const week of grid.weeks) {
      for (const c of week) if (c && c.count > 0) svgParts.push(`${c.dateKey}:${c.count}`);
    }
    const svgKey = svgParts.join("|");

    if (svgKey !== lastSvgKey) {
      lastSvgKey = svgKey;
      const numWeeks = grid.weeks.length;
      const svg = svgEl("svg", {
        class: `au-activity-svg${isSkeleton ? " is-skeleton" : ""}`,
        viewBox: `0 0 ${LEFT_PAD + Math.max(1, numWeeks) * CELL_STEP - CELL_GAP + 2} ${TOP_PAD + 7 * CELL_STEP - CELL_GAP + 2}`,
        role: "img",
        "aria-label": "Daily solved problems calendar heatmap",
      });

      for (const { col, label } of grid.monthLabels) {
        svg.appendChild(
          svgEl(
            "text",
            { class: "au-activity-axis-label", x: LEFT_PAD + col * CELL_STEP, y: 11 },
            label
          )
        );
      }
      for (const [row, text] of DAY_LABELS) {
        svg.appendChild(
          svgEl(
            "text",
            {
              class: "au-activity-axis-label au-activity-day-label",
              x: LEFT_PAD - 6,
              y: TOP_PAD + row * CELL_STEP + CELL_SIZE - 2,
              "text-anchor": "end",
            },
            text
          )
        );
      }
      for (let col = 0; col < numWeeks; col++) {
        const days = grid.weeks[col];
        for (let row = 0; row < 7; row++) {
          const cell = days[row];
          if (!cell) continue;
          svg.appendChild(
            svgEl("rect", {
              class: cell.isFuture
                ? "au-activity-cell au-activity-future"
                : `au-activity-cell au-activity-level-${cell.level}`,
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
            })
          );
        }
      }
      hideTooltip();
      svgContainer.replaceChildren(svg);
    }

    const placeholder = loading && !hasData;
    allTimeStat.valueEl.textContent =
      stats.allTimeSolved != null ? formatCount(stats.allTimeSolved) : placeholder ? "..." : "-";
    periodStat.valueEl.textContent = placeholder ? "..." : formatCount(stats.middleSolved);
    periodStat.labelEl.textContent = stats.middleLabel;
    lastMonthStat.valueEl.textContent = placeholder ? "..." : formatCount(stats.lastMonthSolved);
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
