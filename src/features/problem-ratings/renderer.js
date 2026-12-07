import { positionRelativeTooltip } from "../../shared/dom.js";
import { computeYAxisTicks } from "./aggregate.js";

const CHART_HEIGHT = 300;
const M = { top: 16, right: 16, bottom: 32, left: 42 };
const MIN_CHART_WIDTH = 1040;
const MIN_SLOT_WIDTH = 34;

const formatTip = (b) =>
  `${b.rangeLabel ?? b.rating}: ${b.count} ${b.count === 1 ? "problem" : "problems"} solved`;

export function createProblemRatingsView({ onRefresh } = {}) {
  const section = document.createElement("section");
  section.className = "au-ratings-section";
  section.innerHTML = `<div class="au-ratings-heading-row">
    <h3 class="au-ratings-heading">Problem Ratings</h3>
    <div class="au-ratings-controls">
      <span class="au-ratings-status text-muted"></span>
      <button type="button" class="btn btn-default btn-sm au-ratings-refresh" title="Refresh problem ratings" aria-label="Refresh problem ratings"><span class="glyphicon glyphicon-refresh" aria-hidden="true"></span></button>
    </div>
  </div>
  <div class="panel panel-default au-ratings-panel"><div class="panel-body au-ratings-panel-body">
    <div class="au-ratings-legend"><span class="au-ratings-legend-swatch"></span><span class="au-ratings-legend-label">Problems Solved</span></div>
    <div class="au-ratings-chart-wrap"><div class="au-ratings-svg-scroll"></div><div class="au-ratings-tooltip" hidden></div></div>
    <div class="au-ratings-error text-danger" hidden></div>
  </div></div>`;

  const q = (s) => section.querySelector(s);
  const statusText = q(".au-ratings-status");
  const refreshBtn = q(".au-ratings-refresh");
  const chartWrap = q(".au-ratings-chart-wrap");
  const svgScroll = q(".au-ratings-svg-scroll");
  const tooltip = q(".au-ratings-tooltip");
  const errorBanner = q(".au-ratings-error");

  refreshBtn.addEventListener("click", () => onRefresh?.());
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
    )
      hideTooltip();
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
      svgScroll.innerHTML = `<div class="au-ratings-empty text-muted">${msg}</div>`;
      return;
    }

    const plotH = CHART_HEIGHT - M.top - M.bottom;
    const plotW = Math.max(MIN_CHART_WIDTH - M.left - M.right, buckets.length * MIN_SLOT_WIDTH);
    const totalW = M.left + plotW + M.right;
    const slotW = plotW / buckets.length;
    const barW = Math.max(12, Math.min(40, slotW * 0.68));
    const { ticks, top } = computeYAxisTicks(maxCount);

    const parts = [
      `<svg class="au-ratings-svg" viewBox="0 0 ${totalW} ${CHART_HEIGHT}" role="img" aria-label="Problem ratings bar chart">`,
    ];
    for (const tick of ticks) {
      const y = M.top + plotH - (tick / top) * plotH;
      parts.push(
        `<line class="${tick === 0 ? "au-ratings-axis-line" : "au-ratings-grid-line"}" x1="${M.left}" y1="${y}" x2="${M.left + plotW}" y2="${y}"/>`,
        `<text class="au-ratings-axis-label" x="${M.left - 8}" y="${y + 4}" text-anchor="end">${tick}</text>`
      );
    }
    parts.push(
      `<line class="au-ratings-axis-line" x1="${M.left}" y1="${M.top}" x2="${M.left}" y2="${M.top + plotH}"/>`
    );

    buckets.forEach((b, idx) => {
      const cx = M.left + slotW * (idx + 0.5);
      parts.push(
        `<line class="au-ratings-grid-line-v" x1="${cx}" y1="${M.top}" x2="${cx}" y2="${M.top + plotH}"/>`
      );
      if (b.count > 0) {
        const h = Math.max(2, (b.count / top) * plotH);
        const tip = formatTip(b);
        parts.push(
          `<rect class="au-ratings-bar" x="${cx - barW / 2}" y="${M.top + plotH - h}" width="${barW}" height="${h}" fill="${b.fill}" stroke="${b.stroke}" data-rating="${b.rating}" data-count="${b.count}" data-tooltip="${tip}" tabindex="0" role="img" aria-label="${tip}"/>`
        );
      }
      parts.push(
        `<text class="au-ratings-axis-label" x="${cx}" y="${M.top + plotH + 18}" text-anchor="middle">${b.label ?? b.rating}</text>`
      );
    });
    parts.push("</svg>");
    svgScroll.innerHTML = parts.join("");
  }

  return { root: section, render, destroy: () => section.remove() };
}
