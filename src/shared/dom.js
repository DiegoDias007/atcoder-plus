const SVG_NS = "http://www.w3.org/2000/svg";

export function el(tag, props, children, doc = document) {
  const node = doc.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      if (k === "className") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "dataset") Object.assign(node.dataset, v);
      else if (k === "style") Object.assign(node.style, v);
      else if (k === "on") {
        for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      } else if (k in node && k !== "role" && !k.startsWith("aria-") && !k.startsWith("data-")) {
        node[k] = v;
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  if (children != null) {
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child == null || child === false) continue;
      node.appendChild(typeof child === "string" ? doc.createTextNode(child) : child);
    }
  }
  return node;
}

export function svgEl(tag, attrs, text) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  }
  if (text != null) node.textContent = String(text);
  return node;
}

export function positionRelativeTooltip(tooltip, wrap, target, { pad = 0, gap = 8 } = {}) {
  const wrapRect = wrap.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const tipWidth = tooltip.offsetWidth || tooltip.getBoundingClientRect().width;
  const tipHeight = tooltip.offsetHeight || tooltip.getBoundingClientRect().height;
  const rawLeft = targetRect.left - wrapRect.left + targetRect.width / 2 - tipWidth / 2;
  const left = Math.min(Math.max(pad, rawLeft), Math.max(pad, wrapRect.width - tipWidth - pad));
  const above = targetRect.top - wrapRect.top - tipHeight - gap;
  const top = above >= pad ? above : targetRect.bottom - wrapRect.top + gap;
  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(top)}px`;
}
