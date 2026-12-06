import { computeYAxisTicks } from "./aggregate.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const CHART_HEIGHT = 300;
const MARGIN_TOP = 16;
const MARGIN_RIGHT = 16;
const MARGIN_BOTTOM = 32;
const MARGIN_LEFT = 42;
const MIN_CHART_WIDTH = 1040;
const MIN_SLOT_WIDTH = 34;
const BAR_WIDTH_RATIO = 0.68;

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

function formatTooltipText(bucket) {
  const noun = bucket.count === 1 ? "problem" : "problems";
  const label = bucket.rangeLabel ?? String(bucket.rating);
  return `${label}: ${bucket.count} ${noun} solved`;
}

/**
 * Create the Problem Ratings bar chart section mounted below the activity heatmap.
 */
export function createProblemRatingsView({ onRefresh } = {}) {
  const section = document.createElement("section");
  section.className = "au-ratings-section";

  const headingRow = document.createElement("div");
  headingRow.className = "au-ratings-heading-row";

  const heading = document.createElement("h3");
  heading.className = "au-ratings-heading";
  heading.textContent = "Problem Ratings";
  headingRow.appendChild(heading);

  const controls = document.createElement("div");
  controls.className = "au-ratings-controls";

  const statusText = document.createElement("span");
  statusText.className = "au-ratings-status text-muted";
  controls.appendChild(statusText);

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn btn-default btn-sm au-ratings-refresh";
  refreshBtn.title = "Refresh problem ratings";
  refreshBtn.setAttribute("aria-label", "Refresh problem ratings");

  const refreshIcon = document.createElement("span");
  refreshIcon.className = "glyphicon glyphicon-refresh";
  refreshIcon.setAttribute("aria-hidden", "true");
  refreshBtn.appendChild(refreshIcon);

  refreshBtn.addEventListener("click", () => {
    onRefresh?.();
  });
  controls.appendChild(refreshBtn);

  headingRow.appendChild(controls);
  section.appendChild(headingRow);

  const panel = document.createElement("div");
  panel.className = "panel panel-default au-ratings-panel";

  const panelBody = document.createElement("div");
  panelBody.className = "panel-body au-ratings-panel-body";

  const legend = document.createElement("div");
  legend.className = "au-ratings-legend";

  const legendSwatch = document.createElement("span");
  legendSwatch.className = "au-ratings-legend-swatch";
  legend.appendChild(legendSwatch);

  const legendLabel = document.createElement("span");
  legendLabel.className = "au-ratings-legend-label";
  legendLabel.textContent = "Problems Solved";
  legend.appendChild(legendLabel);

  panelBody.appendChild(legend);

  const chartWrap = document.createElement("div");
  chartWrap.className = "au-ratings-chart-wrap";

  const svgScroll = document.createElement("div");
  svgScroll.className = "au-ratings-svg-scroll";
  chartWrap.appendChild(svgScroll);

  const tooltip = document.createElement("div");
  tooltip.className = "au-ratings-tooltip";
  tooltip.hidden = true;
  chartWrap.appendChild(tooltip);

  panelBody.appendChild(chartWrap);

  const errorBanner = document.createElement("div");
  errorBanner.className = "au-ratings-error text-danger";
  errorBanner.hidden = true;
  panelBody.appendChild(errorBanner);

  panel.appendChild(panelBody);
  section.appendChild(panel);

  function showTooltip(barEl, text) {
    tooltip.textContent = text;
    tooltip.hidden = false;

    const wrapRect = chartWrap.getBoundingClientRect();
    const barRect = barEl.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();

    let left = barRect.left - wrapRect.left + barRect.width / 2 - tipRect.width / 2;
    left = Math.max(4, Math.min(left, wrapRect.width - tipRect.width - 4));
    let top = barRect.top - wrapRect.top - tipRect.height - 8;
    if (top < 4) {
      top = barRect.bottom - wrapRect.top + 8;
    }

    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  }

  function hideTooltip() {
    tooltip.hidden = true;
  }

  function renderChart(buckets, maxCount, { loading, hasData }) {
    hideTooltip();
    svgScroll.textContent = "";

    if (buckets.length === 0) {
      const empty = document.createElement("div");
      empty.className = "au-ratings-empty text-muted";
      empty.textContent =
        loading && !hasData ? "Loading solved problem ratings..." : "No rated problems solved yet.";
      svgScroll.appendChild(empty);
      return;
    }

    const plotHeight = CHART_HEIGHT - MARGIN_TOP - MARGIN_BOTTOM;
    const minPlotWidth = Math.max(
      MIN_CHART_WIDTH - MARGIN_LEFT - MARGIN_RIGHT,
      buckets.length * MIN_SLOT_WIDTH
    );
    const totalWidth = MARGIN_LEFT + minPlotWidth + MARGIN_RIGHT;
    const slotWidth = minPlotWidth / buckets.length;
    const barWidth = Math.max(12, Math.min(40, slotWidth * BAR_WIDTH_RATIO));

    const { ticks, top } = computeYAxisTicks(maxCount);

    const svg = createSvgElement("svg", {
      class: "au-ratings-svg",
      viewBox: `0 0 ${totalWidth} ${CHART_HEIGHT}`,
      role: "img",
      "aria-label": "Problem ratings bar chart",
    });

    // Horizontal gridlines and Y-axis tick labels
    for (const tick of ticks) {
      const y = MARGIN_TOP + plotHeight - (tick / top) * plotHeight;
      svg.appendChild(
        createSvgElement("line", {
          class: tick === 0 ? "au-ratings-axis-line" : "au-ratings-grid-line",
          x1: MARGIN_LEFT,
          y1: y,
          x2: MARGIN_LEFT + minPlotWidth,
          y2: y,
        })
      );

      const label = createSvgElement("text", {
        class: "au-ratings-axis-label",
        x: MARGIN_LEFT - 8,
        y: y + 4,
        "text-anchor": "end",
      });
      label.textContent = String(tick);
      svg.appendChild(label);
    }

    // Left Y-axis line
    svg.appendChild(
      createSvgElement("line", {
        class: "au-ratings-axis-line",
        x1: MARGIN_LEFT,
        y1: MARGIN_TOP,
        x2: MARGIN_LEFT,
        y2: MARGIN_TOP + plotHeight,
      })
    );

    // Vertical gridlines, bars, and X-axis labels
    buckets.forEach((bucket, idx) => {
      const centerX = MARGIN_LEFT + slotWidth * (idx + 0.5);

      svg.appendChild(
        createSvgElement("line", {
          class: "au-ratings-grid-line-v",
          x1: centerX,
          y1: MARGIN_TOP,
          x2: centerX,
          y2: MARGIN_TOP + plotHeight,
        })
      );

      if (bucket.count > 0) {
        const barHeight = Math.max(2, (bucket.count / top) * plotHeight);
        const barX = centerX - barWidth / 2;
        const barY = MARGIN_TOP + plotHeight - barHeight;
        const tipText = formatTooltipText(bucket);

        const rect = createSvgElement("rect", {
          class: "au-ratings-bar",
          x: barX,
          y: barY,
          width: barWidth,
          height: barHeight,
          fill: bucket.fill,
          stroke: bucket.stroke,
          "data-rating": bucket.rating,
          "data-count": bucket.count,
          tabindex: "0",
          role: "img",
          "aria-label": tipText,
        });

        rect.addEventListener("mouseenter", () => showTooltip(rect, tipText));
        rect.addEventListener("mouseleave", hideTooltip);
        rect.addEventListener("focus", () => showTooltip(rect, tipText));
        rect.addEventListener("blur", hideTooltip);

        svg.appendChild(rect);
      }

      const xLabel = createSvgElement("text", {
        class: "au-ratings-axis-label",
        x: centerX,
        y: MARGIN_TOP + plotHeight + 18,
        "text-anchor": "middle",
      });
      xLabel.textContent = bucket.label ?? String(bucket.rating);
      svg.appendChild(xLabel);
    });

    svgScroll.appendChild(svg);
  }

  function render({ buckets, maxCount, loading = false, error = null, hasData = false }) {
    refreshBtn.disabled = loading;
    refreshBtn.classList.toggle("is-loading", loading);
    statusText.textContent = loading ? "Updating..." : "";

    if (error) {
      errorBanner.textContent = error;
      errorBanner.hidden = false;
    } else {
      errorBanner.textContent = "";
      errorBanner.hidden = true;
    }

    renderChart(buckets, maxCount, { loading, hasData });
  }

  return {
    root: section,
    render,
    destroy: () => {
      section.remove();
    },
  };
}
