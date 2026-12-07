import { el, positionRelativeTooltip, svgEl } from "../../shared/dom.js";
import { computeYAxisTicks } from "./aggregate.js";

const CHART_HEIGHT = 300;
const MARGIN = { top: 16, right: 16, bottom: 32, left: 42 };
const MIN_CHART_WIDTH = 1040;
const MIN_SLOT_WIDTH = 34;

const formatTip = (b) =>
  `${b.rangeLabel ?? b.rating}: ${b.count} ${b.count === 1 ? "problem" : "problems"} solved`;

export function createProblemRatingsView({ onRefresh } = {}) {
  const statusText = el("span", { className: "au-ratings-status text-muted" });
  const refreshBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn-default btn-sm au-ratings-refresh",
      title: "Refresh problem ratings",
      "aria-label": "Refresh problem ratings",
      on: { click: () => onRefresh?.() },
    },
    el("span", { className: "glyphicon glyphicon-refresh", "aria-hidden": "true" })
  );
  const svgScroll = el("div", { className: "au-ratings-svg-scroll" });
  const tooltip = el("div", { className: "au-ratings-tooltip", hidden: true });
  const chartWrap = el("div", { className: "au-ratings-chart-wrap" }, [svgScroll, tooltip]);
  const errorBanner = el("div", { className: "au-ratings-error text-danger", hidden: true });

  const section = el("section", { className: "au-ratings-section" }, [
    el("div", { className: "au-ratings-heading-row" }, [
      el("h3", { className: "au-ratings-heading", text: "Problem Ratings" }),
      el("div", { className: "au-ratings-controls" }, [statusText, refreshBtn]),
    ]),
    el(
      "div",
      { className: "panel panel-default au-ratings-panel" },
      el("div", { className: "panel-body au-ratings-panel-body" }, [
        el("div", { className: "au-ratings-legend" }, [
          el("span", { className: "au-ratings-legend-swatch" }),
          el("span", { className: "au-ratings-legend-label", text: "Problems Solved" }),
        ]),
        chartWrap,
        errorBanner,
      ])
    ),
  ]);

  const hideTooltip = () => {
    tooltip.hidden = true;
  };
  const showTooltip = (bar) => {
    const text = bar?.getAttribute?.("data-tooltip");
    if (!text) return hideTooltip();
    tooltip.textContent = text;
    tooltip.hidden = false;
    positionRelativeTooltip(tooltip, chartWrap, bar, { pad: 4, gap: 8 });
  };

  svgScroll.addEventListener("mouseover", (e) => {
    const bar = e.target?.closest?.("rect.au-ratings-bar");
    if (bar) showTooltip(bar);
  });
  svgScroll.addEventListener("mouseout", (e) => {
    if (
      e.target?.closest?.("rect.au-ratings-bar") &&
      !e.relatedTarget?.closest?.("rect.au-ratings-bar")
    ) {
      hideTooltip();
    }
  });
  svgScroll.addEventListener("focusin", (e) => {
    const bar = e.target?.closest?.("rect.au-ratings-bar");
    if (bar) showTooltip(bar);
  });
  svgScroll.addEventListener("focusout", hideTooltip);

  let lastKey = null;

  function render({
    buckets,
    maxCount,
    loading = false,
    error = null,
    hasData = false,
    deferred = false,
  }) {
    refreshBtn.disabled = loading;
    refreshBtn.classList.toggle("is-loading", loading);
    statusText.textContent = loading ? "Updating..." : "";
    errorBanner.textContent = error || "";
    errorBanner.hidden = !error;

    const key =
      buckets.length === 0
        ? `empty:${loading && !hasData ? 1 : 0}:${deferred ? 1 : 0}`
        : buckets.map((b) => `${b.rating}:${b.count}`).join("|");
    if (key === lastKey) return;
    lastKey = key;

    hideTooltip();
    if (buckets.length === 0) {
      const msg =
        loading && !hasData
          ? "Loading solved problem ratings..."
          : deferred
            ? "Scroll to load solved problem ratings..."
            : "No rated problems solved yet.";
      svgScroll.replaceChildren(el("div", { className: "au-ratings-empty text-muted", text: msg }));
      return;
    }

    const plotHeight = CHART_HEIGHT - MARGIN.top - MARGIN.bottom;
    const plotWidth = Math.max(
      MIN_CHART_WIDTH - MARGIN.left - MARGIN.right,
      buckets.length * MIN_SLOT_WIDTH
    );
    const totalWidth = MARGIN.left + plotWidth + MARGIN.right;
    const slotWidth = plotWidth / buckets.length;
    const barWidth = Math.max(12, Math.min(40, slotWidth * 0.68));
    const { ticks, top } = computeYAxisTicks(maxCount);

    const svg = svgEl("svg", {
      class: "au-ratings-svg",
      viewBox: `0 0 ${totalWidth} ${CHART_HEIGHT}`,
      role: "img",
      "aria-label": "Problem ratings bar chart",
    });

    for (const tick of ticks) {
      const y = MARGIN.top + plotHeight - (tick / top) * plotHeight;
      svg.appendChild(
        svgEl("line", {
          class: tick === 0 ? "au-ratings-axis-line" : "au-ratings-grid-line",
          x1: MARGIN.left,
          y1: y,
          x2: MARGIN.left + plotWidth,
          y2: y,
        })
      );
      svg.appendChild(
        svgEl(
          "text",
          { class: "au-ratings-axis-label", x: MARGIN.left - 8, y: y + 4, "text-anchor": "end" },
          tick
        )
      );
    }

    svg.appendChild(
      svgEl("line", {
        class: "au-ratings-axis-line",
        x1: MARGIN.left,
        y1: MARGIN.top,
        x2: MARGIN.left,
        y2: MARGIN.top + plotHeight,
      })
    );

    buckets.forEach((b, idx) => {
      const cx = MARGIN.left + slotWidth * (idx + 0.5);
      svg.appendChild(
        svgEl("line", {
          class: "au-ratings-grid-line-v",
          x1: cx,
          y1: MARGIN.top,
          x2: cx,
          y2: MARGIN.top + plotHeight,
        })
      );
      if (b.count > 0) {
        const h = Math.max(2, (b.count / top) * plotHeight);
        const tip = formatTip(b);
        svg.appendChild(
          svgEl("rect", {
            class: "au-ratings-bar",
            x: cx - barWidth / 2,
            y: MARGIN.top + plotHeight - h,
            width: barWidth,
            height: h,
            fill: b.fill,
            stroke: b.stroke,
            "data-rating": b.rating,
            "data-count": b.count,
            "data-tooltip": tip,
            tabindex: 0,
            role: "img",
            "aria-label": tip,
          })
        );
      }
      svg.appendChild(
        svgEl(
          "text",
          {
            class: "au-ratings-axis-label",
            x: cx,
            y: MARGIN.top + plotHeight + 18,
            "text-anchor": "middle",
          },
          b.label ?? b.rating
        )
      );
    });

    svgScroll.replaceChildren(svg);
  }

  return { root: section, render, destroy: () => section.remove() };
}
