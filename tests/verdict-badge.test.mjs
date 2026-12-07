import assert from "node:assert/strict";
import test from "node:test";
import {
  attachVerdictTooltip,
  createVerdictBadge,
  getVerdictBadgeMeta,
} from "../src/shared/verdict-badge.js";

function createFakeEl(tagName) {
  const attrs = {};
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    _rect: { left: 200, top: 200, width: 32, height: 18, bottom: 218, right: 232 },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => {
      attrs[k] = String(v);
    },
    getBoundingClientRect: () => el._rect,
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (
          sel === "[data-au-tooltip]" &&
          (cur.dataset?.auTooltip || cur.getAttribute("data-au-tooltip"))
        ) {
          return cur;
        }
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(sel) {
      const cls = sel.slice(1);
      for (const c of el.children) {
        if (c.className.split(/\s+/).includes(cls)) return c;
      }
      return null;
    },
  };
  return el;
}

test("createVerdictBadge builds native AtCoder badges with tooltip metadata for all verdict types", () => {
  const doc = { createElement: (t) => createFakeEl(t) };

  const ac = createVerdictBadge("AC", { doc });
  assert.equal(ac.className, "label label-success au-verdict-badge");
  assert.equal(ac.textContent, "AC");
  assert.equal(ac.dataset.auTooltip, "Accepted");
  assert.equal(ac.getAttribute("aria-label"), "Accepted");

  const tle = createVerdictBadge("TLE", { doc });
  assert.equal(tle.className, "label label-warning au-verdict-badge");
  assert.equal(tle.dataset.auTooltip, "Time Limit Exceeded");

  const judging = createVerdictBadge("12/45", { doc });
  assert.equal(judging.className, "label label-default au-verdict-badge");
  assert.equal(judging.dataset.auTooltip, "Judging");

  const empty = createVerdictBadge("", { doc });
  assert.equal(empty.textContent, "-");
  assert.equal(empty.dataset.auTooltip, undefined);
  assert.equal(getVerdictBadgeMeta(""), null);
});

test("attachVerdictTooltip shows and hides the shared Bootstrap tooltip on hover", () => {
  const body = createFakeEl("body");
  const table = createFakeEl("table");
  const doc = {
    body,
    defaultView: { innerWidth: 1200, addEventListener: () => {} },
    createElement: (t) => createFakeEl(t),
    getElementById: (id) => body.children.find((c) => c.id === id) || null,
  };

  const badge = createVerdictBadge("WA", { doc });
  table.appendChild(badge);
  attachVerdictTooltip(table, doc);

  const tip = doc.getElementById("au-verdict-tooltip");
  assert.ok(tip);
  tip._rect = { left: 0, top: 0, width: 100, height: 26, bottom: 26, right: 100 };

  table.dispatch("mouseover", { target: badge });
  assert.equal(tip.style.display, "block");
  assert.equal(tip.querySelector(".tooltip-inner").textContent, "Wrong Answer");
  assert.ok(tip.className.includes("top"));
  assert.ok(tip.className.includes("in"));

  table.dispatch("mouseout", { target: badge, relatedTarget: null });
  assert.equal(tip.style.display, "none");
});
