import assert from "node:assert/strict";
import test from "node:test";
import { mountTasksStatusFeature } from "../src/features/tasks-status/index.js";
import {
  areAllTasksAccepted,
  computeTaskStatuses,
  getVerdictBadgeMeta,
} from "../src/features/tasks-status/status.js";

function createFakeElement(tagName, { attrs = {}, textContent = "" } = {}) {
  const classes = new Set();
  const listeners = new Map();

  const el = {
    tagName: tagName.toUpperCase(),
    id: "",
    title: "",
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    _attrs: { ...attrs },
    _textContent: textContent,
    _rect: { left: 100, top: 80, width: 32, height: 18, bottom: 98, right: 132 },
    get childNodes() {
      return this.children;
    },
    get className() {
      return Array.from(classes).join(" ");
    },
    set className(value) {
      classes.clear();
      for (const part of String(value || "").split(/\s+/)) {
        if (part) classes.add(part);
      }
    },
    classList: {
      add(cls) {
        classes.add(cls);
      },
      remove(cls) {
        classes.delete(cls);
      },
      contains(cls) {
        return classes.has(cls);
      },
      toggle(cls, force) {
        if (force === undefined) {
          if (classes.has(cls)) {
            classes.delete(cls);
            return false;
          }
          classes.add(cls);
          return true;
        }
        if (force) {
          classes.add(cls);
          return true;
        }
        classes.delete(cls);
        return false;
      },
    },
    get firstChild() {
      return this.children[0] || null;
    },
    get firstElementChild() {
      return this.children[0] || null;
    },
    get textContent() {
      return this._textContent;
    },
    set textContent(value) {
      this._textContent = String(value);
      if (this._textContent === "") {
        this.children = [];
      }
    },
    getAttribute(name) {
      return name in this._attrs ? this._attrs[name] : null;
    },
    setAttribute(name, value) {
      this._attrs[name] = String(value);
    },
    removeAttribute(name) {
      delete this._attrs[name];
    },
    getBoundingClientRect() {
      return this._rect;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, event) {
      for (const fn of listeners.get(type) || []) {
        fn(event);
      }
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      if (!this.children.includes(child)) {
        this.children.push(child);
      }
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (selector === "table" && cur.tagName === "TABLE") return cur;
        if (selector === "[data-au-tooltip]" && cur.dataset?.auTooltip) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      if (selector === 'a[href*="/tasks/"]') {
        const matches = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.tagName === "A" && (child.getAttribute("href") || "").includes("/tasks/")) {
              matches.push(child);
            }
            walk(child);
          }
        };
        walk(this);
        return matches;
      }
      if (selector === ".tooltip-arrow" || selector === ".tooltip-inner") {
        const cls = selector.slice(1);
        const matches = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.classList.contains(cls)) matches.push(child);
            walk(child);
          }
        };
        walk(this);
        return matches;
      }
      if (selector === "tbody tr") {
        const tbody = this.children.find((c) => c.tagName === "TBODY");
        return tbody ? tbody.children.filter((c) => c.tagName === "TR") : [];
      }
      if (selector === "table.table tbody tr") {
        const matches = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.tagName === "TABLE" && child.classList.contains("table")) {
              matches.push(...child.querySelectorAll("tbody tr"));
            } else {
              walk(child);
            }
          }
        };
        walk(this);
        return matches;
      }
      return [];
    },
  };
  return el;
}

function createFakeTasksDocument(taskDefs) {
  const body = createFakeElement("body");
  const mainContainer = createFakeElement("div");
  const table = createFakeElement("table");
  table.className = "table table-bordered table-striped";

  const thead = createFakeElement("thead");
  const headerRow = createFakeElement("tr");
  headerRow.appendChild(createFakeElement("th", { textContent: "" }));
  headerRow.appendChild(createFakeElement("th", { textContent: "Task Name" }));
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = createFakeElement("tbody");
  const rows = [];
  for (const { letter, screenName, name } of taskDefs) {
    const tr = createFakeElement("tr");
    const letterTd = createFakeElement("td");
    letterTd.appendChild(
      createFakeElement("a", {
        attrs: { href: `/contests/abc400/tasks/${screenName}` },
        textContent: letter,
      })
    );
    const nameTd = createFakeElement("td");
    nameTd.appendChild(
      createFakeElement("a", {
        attrs: { href: `/contests/abc400/tasks/${screenName}` },
        textContent: name,
      })
    );
    tr.appendChild(letterTd);
    tr.appendChild(nameTd);
    tbody.appendChild(tr);
    rows.push(tr);
  }
  table.appendChild(tbody);
  mainContainer.appendChild(table);
  body.appendChild(mainContainer);

  const defaultView = {
    innerWidth: 1200,
    addEventListener: () => {},
  };

  return {
    body,
    table,
    headerRow,
    rows,
    doc: {
      body,
      defaultView,
      getElementById(id) {
        if (id === "main-container") return mainContainer;
        return body.children.find((c) => c.id === id) || null;
      },
      createElement(tagName) {
        return createFakeElement(tagName);
      },
    },
  };
}

test("computeTaskStatuses gives AC precedence and picks the latest non-AC verdict (including CE and WJ)", () => {
  const submissions = [
    { taskScreenName: "abc400_a", status: "AC", timestampMs: 100 },
    { taskScreenName: "abc400_b", status: "WA", timestampMs: 300 },
    { taskScreenName: "abc400_b", status: "AC", timestampMs: 200 }, // Earlier AC still wins over later WA
    { taskScreenName: "abc400_c", status: "AC", timestampMs: 250 },
    { taskScreenName: "abc400_c", status: "TLE", timestampMs: 150 },
    { taskScreenName: "abc400_d", status: "WA", timestampMs: 400 },
    { taskScreenName: "abc400_d", status: "CE", timestampMs: 200 }, // Older CE must not overwrite newer WA
    { taskScreenName: "abc400_e", status: "CE", timestampMs: 500 },
    { taskScreenName: "abc400_e", status: "WA", timestampMs: 100 }, // Newer CE wins over older WA
    { taskScreenName: "abc400_f", status: "WJ", timestampMs: 600 },
    { taskScreenName: "abc400_g", status: "", timestampMs: 700 },
    { taskScreenName: "other_x", status: "AC", timestampMs: 800 },
  ];

  const allowed = new Set([
    "abc400_a",
    "abc400_b",
    "abc400_c",
    "abc400_d",
    "abc400_e",
    "abc400_f",
    "abc400_g",
  ]);
  const statuses = computeTaskStatuses(submissions, allowed);

  assert.deepEqual(statuses, {
    abc400_a: "AC",
    abc400_b: "AC",
    abc400_c: "AC",
    abc400_d: "WA",
    abc400_e: "CE",
    abc400_f: "WJ",
  });
});

test("computeTaskStatuses handles out-of-order timestamps and newest-first order without timestamps", () => {
  // Out-of-order timestamps: later timestamp wins, and higher submissionId breaks ties
  const outOfOrder = computeTaskStatuses([
    { taskScreenName: "abc400_a", status: "CE", timestampMs: 100, submissionId: 10 },
    { taskScreenName: "abc400_a", status: "TLE", timestampMs: 200, submissionId: 11 },
    { taskScreenName: "abc400_a", status: "WA", timestampMs: 200, submissionId: 12 },
  ]);
  assert.deepEqual(outOfOrder, { abc400_a: "WA" });

  // Without timestamps: newest-first input order is preserved unless AC appears
  const noTimestamps = computeTaskStatuses([
    { taskScreenName: "abc400_a", status: "WA" },
    { taskScreenName: "abc400_a", status: "CE" },
    { taskScreenName: "abc400_b", status: "TLE" },
    { taskScreenName: "abc400_b", status: "AC" },
  ]);
  assert.deepEqual(noTimestamps, {
    abc400_a: "WA",
    abc400_b: "AC",
  });
});

test("getVerdictBadgeMeta maps AtCoder verdicts to native Bootstrap label classes, bar classes, and titles", () => {
  assert.deepEqual(getVerdictBadgeMeta("AC"), {
    text: "AC",
    labelClass: "label-success",
    barClass: "au-task-bar-ac",
    title: "Accepted",
  });
  assert.deepEqual(getVerdictBadgeMeta("CE"), {
    text: "CE",
    labelClass: "label-warning",
    barClass: "au-task-bar-warn",
    title: "Compilation Error",
  });
  assert.deepEqual(getVerdictBadgeMeta("WA"), {
    text: "WA",
    labelClass: "label-warning",
    barClass: "au-task-bar-warn",
    title: "Wrong Answer",
  });
  assert.deepEqual(getVerdictBadgeMeta("WJ"), {
    text: "WJ",
    labelClass: "label-default",
    barClass: "au-task-bar-pending",
    title: "Waiting for Judging",
  });
  assert.deepEqual(getVerdictBadgeMeta("12/20"), {
    text: "12/20",
    labelClass: "label-default",
    barClass: "au-task-bar-pending",
    title: "Judging",
  });
  assert.equal(getVerdictBadgeMeta(""), null);
  assert.equal(getVerdictBadgeMeta(null), null);
});

test("areAllTasksAccepted returns true only when every required task has an AC", () => {
  const required = new Set(["abc400_a", "abc400_b"]);

  assert.equal(
    areAllTasksAccepted([{ taskScreenName: "abc400_a", status: "AC" }], required),
    false
  );
  assert.equal(
    areAllTasksAccepted(
      [
        { taskScreenName: "abc400_a", status: "AC" },
        { taskScreenName: "abc400_b", status: "WA" },
      ],
      required
    ),
    false
  );
  assert.equal(
    areAllTasksAccepted(
      [
        { taskScreenName: "abc400_a", status: "AC" },
        { taskScreenName: "abc400_b", status: "AC" },
      ],
      required
    ),
    true
  );
});

test("mountTasksStatusFeature applies left accent bars, right-aligned badges, and hover tooltips without adding columns", async () => {
  const { table, headerRow, rows, doc } = createFakeTasksDocument([
    { letter: "A", screenName: "abc400_a", name: "Task A" },
    { letter: "B", screenName: "abc400_b", name: "Task B" },
    { letter: "C", screenName: "abc400_c", name: "Task C" },
    { letter: "D", screenName: "abc400_d", name: "Task D" },
  ]);

  let writtenCache = null;
  const client = {
    readTasksStatusCache: () => ({ abc400_a: "WA", abc400_b: "CE", abc400_d: "WA" }),
    writeTasksStatusCache: (_contestId, statuses) => {
      writtenCache = statuses;
    },
    fetchMyContestSubmissions: async () => [
      { taskScreenName: "abc400_a", status: "AC", timestampMs: 300 },
      { taskScreenName: "abc400_b", status: "CE", timestampMs: 200 },
      { taskScreenName: "abc400_c", status: "WA", timestampMs: 100 },
    ],
  };

  await mountTasksStatusFeature({ contestId: "abc400", client, doc });

  // Original columns preserved (no extra column added) and table marked for balanced left padding
  assert.equal(headerRow.children.length, 2);
  assert.equal(table.classList.contains("au-tasks-status-table"), true);

  // Row A upgraded from cached WA to fresh AC
  assert.equal(rows[0].children.length, 2);
  assert.equal(rows[0].className, "");
  assert.equal(rows[0].children[0].classList.contains("au-task-bar-ac"), true);
  assert.equal(rows[0].children[0].classList.contains("au-task-bar-warn"), false);
  assert.equal(rows[0].children[0].dataset.auTooltip, "Accepted");

  const wrapA = rows[0].children[1].firstElementChild;
  assert.equal(wrapA.className, "au-task-name-wrap");
  assert.equal(wrapA.children.length, 2);
  assert.equal(wrapA.children[0].firstElementChild.textContent, "Task A");
  const badgeA = wrapA.children[1];
  assert.equal(badgeA.textContent, "AC");
  assert.equal(badgeA.className, "label label-success au-task-status-badge");
  assert.equal(badgeA.dataset.auTooltip, "Accepted");
  assert.equal(badgeA.getAttribute("aria-label"), "Accepted");

  // Row B shows CE warning bar + badge
  assert.equal(rows[1].children[0].classList.contains("au-task-bar-warn"), true);
  const badgeB = rows[1].children[1].firstElementChild.children[1];
  assert.equal(badgeB.textContent, "CE");
  assert.equal(badgeB.className, "label label-warning au-task-status-badge");
  assert.equal(badgeB.dataset.auTooltip, "Compilation Error");

  // Row C shows WA warning bar + badge
  assert.equal(rows[2].children[0].classList.contains("au-task-bar-warn"), true);
  const badgeC = rows[2].children[1].firstElementChild.children[1];
  assert.equal(badgeC.textContent, "WA");
  assert.equal(badgeC.dataset.auTooltip, "Wrong Answer");

  // Row D had stale cached WA, now cleared because fresh fetch has no submission for D
  assert.equal(rows[3].children[0].classList.contains("au-task-bar-warn"), false);
  assert.equal(rows[3].children[0].dataset.auTooltip, undefined);
  assert.equal(rows[3].children[1].firstElementChild.children.length, 1);

  // Hovering a badge displays the floating Bootstrap tooltip with fixed positioning and mouseout hides it
  const tooltipEl = doc.getElementById("au-task-status-tooltip");
  assert.ok(tooltipEl);
  assert.equal(tooltipEl.style.position, "fixed");

  badgeC._rect = { left: 420, top: 260, width: 32, height: 18, bottom: 278, right: 452 };
  tooltipEl._rect = { left: 0, top: 0, width: 96, height: 28, bottom: 28, right: 96 };
  table.dispatchEvent("mouseover", { target: badgeC });
  assert.equal(tooltipEl.style.display, "block");
  assert.equal(tooltipEl.querySelector(".tooltip-inner").textContent, "Wrong Answer");
  assert.equal(tooltipEl.classList.contains("top"), true);
  assert.equal(tooltipEl.classList.contains("in"), true);
  assert.equal(tooltipEl.style.top, "232px");
  assert.equal(tooltipEl.style.left, "388px");

  table.dispatchEvent("mouseout", { target: badgeC, relatedTarget: null });
  assert.equal(tooltipEl.style.display, "none");

  // Hovering an accented letter cell near AtCoder's fixed top navbar flips the tooltip below it
  const letterLinkA = rows[0].children[0].firstElementChild;
  rows[0].children[0]._rect = { left: 120, top: 60, width: 36, height: 37, bottom: 97, right: 156 };
  table.dispatchEvent("mouseover", { target: letterLinkA });
  assert.equal(tooltipEl.style.display, "block");
  assert.equal(tooltipEl.querySelector(".tooltip-inner").textContent, "Accepted");
  assert.equal(tooltipEl.classList.contains("bottom"), true);
  assert.equal(tooltipEl.style.top, "97px");

  assert.deepEqual(writtenCache, {
    abc400_a: "AC",
    abc400_b: "CE",
    abc400_c: "WA",
  });
});

test("mountTasksStatusFeature leaves table unmodified when user is logged out and uncached", async () => {
  const { table, headerRow, rows, doc } = createFakeTasksDocument([
    { letter: "A", screenName: "abc400_a", name: "Task A" },
  ]);

  const client = {
    readTasksStatusCache: () => null,
    writeTasksStatusCache: () => {
      throw new Error("Should not write cache when submissions are null");
    },
    fetchMyContestSubmissions: async () => null,
  };

  await mountTasksStatusFeature({ contestId: "abc400", client, doc });

  assert.equal(table.classList.contains("au-tasks-status-table"), false);
  assert.equal(headerRow.children.length, 2);
  assert.equal(rows[0].children[1].firstElementChild.tagName, "A");
});

test("mountTasksStatusFeature uses incremental watermark from sessionStorage and merges delta submissions", async () => {
  const { rows, doc } = createFakeTasksDocument([
    { letter: "A", screenName: "abc400_a", name: "Task A" },
    { letter: "B", screenName: "abc400_b", name: "Task B" },
  ]);

  let receivedOptions = null;
  let writtenStatuses = null;
  let writtenSubs = null;

  const client = {
    readTasksStatusCacheEntry: () => ({
      statuses: { abc400_a: "AC" },
      submissions: [
        { submissionId: 100, timestampMs: 1_000, taskScreenName: "abc400_a", status: "AC" },
      ],
    }),
    readTasksStatusCache: () => ({ abc400_a: "AC" }),
    writeTasksStatusCache: (_contestId, statuses, subs) => {
      writtenStatuses = statuses;
      writtenSubs = subs;
    },
    fetchMyContestSubmissions: async (_contestId, options) => {
      receivedOptions = options;
      return [{ submissionId: 101, timestampMs: 2_000, taskScreenName: "abc400_b", status: "WA" }];
    },
  };

  await mountTasksStatusFeature({ contestId: "abc400", client, doc });

  assert.equal(receivedOptions.stopAtSubmissionId, 100);
  assert.deepEqual(writtenStatuses, { abc400_a: "AC", abc400_b: "WA" });
  assert.deepEqual(
    writtenSubs.map((s) => s.submissionId),
    [101, 100]
  );
  assert.equal(rows[0].children[0].classList.contains("au-task-bar-ac"), true);
  assert.equal(rows[1].children[0].classList.contains("au-task-bar-warn"), true);
});
