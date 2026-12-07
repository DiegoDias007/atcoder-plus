import { isPendingVerdict } from "../atcoder/parsers.js";

const VERDICT_TITLES = {
  AC: "Accepted",
  WA: "Wrong Answer",
  TLE: "Time Limit Exceeded",
  MLE: "Memory Limit Exceeded",
  RE: "Runtime Error",
  CE: "Compilation Error",
  OLE: "Output Limit Exceeded",
  QLE: "Query Limit Exceeded",
  IE: "Internal Error",
  WJ: "Waiting for Judging",
  WR: "Waiting for Rejudging",
};

const TOOLTIP_ID = "au-verdict-tooltip";
const MARGIN = 8;
const TOP_CLEARANCE = 56;
const ARROW_INSET = 10;

export function getVerdictBadgeMeta(verdict) {
  const text = typeof verdict === "string" ? verdict.trim() : "";
  if (!text) return null;
  if (text === "AC") {
    return {
      text,
      labelClass: "label-success",
      barClass: "au-task-bar-ac",
      title: VERDICT_TITLES.AC,
    };
  }
  if (isPendingVerdict(text)) {
    return {
      text,
      labelClass: "label-default",
      barClass: "au-task-bar-pending",
      title: VERDICT_TITLES[text] || "Judging",
    };
  }
  return {
    text,
    labelClass: "label-warning",
    barClass: "au-task-bar-warn",
    title: VERDICT_TITLES[text] || text,
  };
}

export function syncVerdictBadge(badge, meta) {
  const cls = `label ${meta.labelClass} au-verdict-badge`;
  if (badge.className !== cls) badge.className = cls;
  if (badge.dataset && badge.dataset.auTooltip !== meta.title) badge.dataset.auTooltip = meta.title;
  badge.setAttribute?.("data-au-tooltip", meta.title);
  if (badge.getAttribute?.("aria-label") !== meta.title)
    badge.setAttribute?.("aria-label", meta.title);
  if (badge.textContent !== meta.text) badge.textContent = meta.text;
}

export function createVerdictBadge(verdict, { fallbackText = "-", doc = document } = {}) {
  const badge = doc.createElement("span");
  const meta = getVerdictBadgeMeta(verdict);
  if (meta) {
    syncVerdictBadge(badge, meta);
  } else {
    badge.className = "label label-default au-verdict-badge";
    badge.textContent = fallbackText;
  }
  return badge;
}

function getOrCreateTooltip(doc) {
  if (!doc?.body || typeof doc.createElement !== "function") return null;
  let el = doc.getElementById?.(TOOLTIP_ID) || null;
  if (el)
    return {
      el,
      arrow: el.querySelector(".tooltip-arrow"),
      inner: el.querySelector(".tooltip-inner"),
    };

  el = doc.createElement("div");
  el.id = TOOLTIP_ID;
  el.className = "tooltip top fade au-verdict-tooltip";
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

export function attachVerdictTooltip(container, doc = document) {
  if (!container || typeof container.addEventListener !== "function") return;
  if (container.dataset?.auVerdictTooltipBound === "1") return;
  const tip = getOrCreateTooltip(doc);
  if (!tip?.inner || !tip.arrow) return;
  if (container.dataset) container.dataset.auVerdictTooltipBound = "1";

  let activeTarget = null;
  const hide = () => {
    activeTarget = null;
    tip.el.className = "tooltip top fade au-verdict-tooltip";
    tip.el.style.display = "none";
  };

  const show = (target) => {
    const text = target?.dataset?.auTooltip || target?.getAttribute?.("data-au-tooltip");
    if (!text) return hide();
    activeTarget = target;
    tip.inner.textContent = text;
    tip.el.className = "tooltip top fade au-verdict-tooltip";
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

    tip.el.className = `tooltip ${above ? "top" : "bottom"} fade in au-verdict-tooltip`;
    tip.el.style.left = `${Math.round(left)}px`;
    tip.el.style.top = `${Math.round(top)}px`;
    tip.arrow.style.left = `${Math.round(arrowX)}px`;
  };

  container.addEventListener("mouseover", (e) => {
    const target = e.target?.closest?.("[data-au-tooltip]");
    if (target && target !== activeTarget) show(target);
  });
  container.addEventListener("mouseout", (e) => {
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
