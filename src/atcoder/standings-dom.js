import { extractTaskScreenName, normalizeStandingsFlagSrc } from "./parsers.js";

export function getStandingsTable(doc = document) {
  const tbody =
    doc.getElementById("standings-tbody") ||
    doc.querySelector("#vue-standings table tbody") ||
    doc.querySelector("table.table-bordered tbody");
  const table = tbody?.closest("table");
  return tbody && table ? { table, tbody } : null;
}

export function inspectTableHeader(table) {
  const headerRow = table.querySelector("thead tr");
  if (!headerRow) return null;
  const ths = [];
  let scoreIndex = -1;
  let solvedHeaderEl = null;
  const tasks = [];

  for (const el of headerRow.children) {
    if (el.tagName !== "TH") continue;
    const i = ths.length;
    ths.push(el);
    if (el.dataset.auCol === "solved") {
      solvedHeaderEl = el;
      continue;
    }
    const text = (el.textContent || "").trim().toLowerCase();
    if (scoreIndex === -1 && (text === "score" || text === "得点" || text.startsWith("score"))) {
      scoreIndex = i;
      continue;
    }
    const taskLink = el.querySelector('a[href*="/tasks/"]');
    const name = taskLink ? extractTaskScreenName(taskLink.getAttribute("href") || "") : null;
    if (name) tasks.push(name);
  }

  if (scoreIndex === -1 && ths.length >= 3) scoreIndex = 2;
  return { headerRow, ths, scoreIndex, solvedHeaderEl, tasks };
}

export function isNonParticipantRow(row) {
  if (!row || row.dataset?.auUpsolve) return false;
  let tdCount = 0;
  let thirdTd = null;
  for (const el of row.children) {
    if (el.tagName !== "TD") continue;
    tdCount++;
    if (tdCount === 3) thirdTd = el;
    else if (tdCount > 3) return false;
  }
  return tdCount === 3 && (thirdTd.colSpan || 1) > 1;
}

export function isSummaryRow(row) {
  return Boolean(row?.firstElementChild && (row.firstElementChild.colSpan || 1) >= 2);
}

export function isFavoritesOnlyActive(tbody, vueFavOnly) {
  if (typeof vueFavOnly === "boolean") return vueFavOnly;
  if (typeof document !== "undefined") {
    for (const label of document.querySelectorAll("#vue-standings label")) {
      const text = (label.textContent || "").trim().toLowerCase();
      if (/favs? only|favorites only|お気に入りのみ/.test(text)) {
        const cb = label.querySelector('input[type="checkbox"]');
        if (cb) return cb.checked;
      }
    }
  }
  if (tbody) {
    for (const row of tbody.children) if (isNonParticipantRow(row)) return true;
  }
  return false;
}

export function collectFavoriteUserGroups(tbody) {
  const participants = [];
  const nonParticipants = [];
  if (!tbody) return { participants, nonParticipants };
  for (const row of tbody.children) {
    if (row.tagName !== "TR" || row.dataset.auUpsolve || isSummaryRow(row)) continue;
    const link = row.querySelector('a[href^="/users/"]');
    const name = ((link ? link.textContent : row.children[1]?.textContent) || "").trim();
    if (!name || name === "-") continue;
    (isNonParticipantRow(row) ? nonParticipants : participants).push(name);
  }
  return { participants, nonParticipants };
}

function captureDashTemplate(cell) {
  if (!cell || (cell.textContent || "").trim() !== "-") return null;
  const firstEl = cell.firstElementChild;
  let innerNode = null;
  if (firstEl && (firstEl.textContent || "").trim() === "-") {
    innerNode = firstEl.cloneNode(true);
    if (innerNode.tagName === "P") innerNode.classList.add("au-result-line");
  }
  let color = null;
  try {
    color = window.getComputedStyle(firstEl || cell).color || null;
  } catch {}
  return { className: cell.className, innerNode, color };
}

const pickRating = (inc, cur) =>
  inc && inc !== "user-unrated" ? inc : cur && cur !== "user-unrated" ? cur : inc || cur || null;

export function createNativeStyleHarvester() {
  const userMeta = new Map();
  const harvestedRows = new WeakSet();
  let selfRowClasses = [];
  let nativeSearchIconNode = null;
  const dashTemplates = { result: null, rank: null };
  let version = 0;

  function mergeUserMeta(username, patch) {
    if (!username || !patch) return;
    const key = username.toLowerCase();
    const prev = userMeta.get(key) || {};
    const next = {
      displayName: patch.displayName || prev.displayName || username,
      ratingClass: pickRating(patch.ratingClass, prev.ratingClass),
      flagSrc: patch.flagSrc || prev.flagSrc || null,
      iconSrc: patch.iconSrc || prev.iconSrc || null,
      harvestedFromParticipant: Boolean(
        patch.harvestedFromParticipant || prev.harvestedFromParticipant
      ),
    };
    if (
      prev.displayName !== next.displayName ||
      prev.ratingClass !== next.ratingClass ||
      prev.flagSrc !== next.flagSrc ||
      prev.iconSrc !== next.iconSrc ||
      prev.harvestedFromParticipant !== next.harvestedFromParticipant
    ) {
      userMeta.set(key, next);
      version++;
    }
  }

  function harvest(tbody, currentUserScreenName) {
    if (!tbody) return;
    const currentUserKey = currentUserScreenName?.toLowerCase() || null;

    for (const row of tbody.children) {
      if (row.tagName !== "TR" || row.dataset?.auUpsolve || harvestedRows.has(row)) continue;
      harvestedRows.add(row);

      const nonParticipant = isNonParticipantRow(row);
      const summary = isSummaryRow(row);

      if (!dashTemplates.rank && nonParticipant) {
        dashTemplates.rank = captureDashTemplate(row.querySelector("td.standings-rank"));
      }
      if (!dashTemplates.result && !nonParticipant && !summary) {
        for (const cell of row.querySelectorAll("td.standings-result")) {
          if (cell.dataset.auCol === "solved" || (cell.colSpan || 1) > 1) continue;
          const tpl = captureDashTemplate(cell);
          if (tpl) {
            dashTemplates.result = tpl;
            break;
          }
        }
      }
      if (!nativeSearchIconNode && !nonParticipant && !summary) {
        const iconEl = row.querySelector(
          'a[href*="/submissions"][href*="f.User="]'
        )?.firstElementChild;
        if (iconEl) nativeSearchIconNode = iconEl.cloneNode(true);
      }

      const userLink = row.querySelector('a[href^="/users/"]');
      const username = (userLink?.textContent || "").trim();
      if (!username) continue;

      if (currentUserKey && username.toLowerCase() === currentUserKey && row.classList.length > 0) {
        const nativeClasses = Array.from(row.classList).filter((c) => !c.startsWith("au-"));
        if (nativeClasses.length > 0 && nativeClasses.join(" ") !== selfRowClasses.join(" ")) {
          selfRowClasses = nativeClasses;
          version++;
        }
      }

      const colorSpan = userLink.querySelector("span[class*='user-']");
      const rawRating = colorSpan
        ? Array.from(colorSpan.classList).find((c) => c.startsWith("user-")) || null
        : null;
      const userCell = userLink.closest("td") || row;
      const flagSrc = normalizeStandingsFlagSrc(
        userCell.querySelector('img[src*="/flag/"], img[src*="/flag32/"]')?.getAttribute("src") ||
          null
      );
      const iconSrc =
        userCell
          .querySelector(
            'img[class*="user-rating-stage"], img[src*="/assets/user/"], img[src*="crown"]'
          )
          ?.getAttribute("src") || null;

      mergeUserMeta(username, {
        displayName: username,
        ratingClass: nonParticipant && rawRating === "user-unrated" ? null : rawRating,
        flagSrc,
        iconSrc,
        harvestedFromParticipant: !nonParticipant && !summary,
      });
    }
  }

  return {
    harvest,
    mergeUserMeta,
    getVersion: () => version,
    getUserMeta: (u) => userMeta.get(u.toLowerCase()) || null,
    getSelfRowClasses: () => selfRowClasses,
    getDashTemplate: (kind) => dashTemplates[kind] || null,
    getSearchIconNode: () => nativeSearchIconNode,
  };
}

export function createStandingsObserver({ onDomMutation, onRender }) {
  let isMutating = false;
  let renderScheduled = false;
  const vueRoot = document.getElementById("vue-standings") || document.body;
  const observer = vueRoot
    ? new MutationObserver(() => {
        if (isMutating) return;
        onDomMutation?.();
        schedule();
      })
    : null;
  observer?.observe(vueRoot, { childList: true, subtree: true });

  function runMutating(fn) {
    isMutating = true;
    try {
      return fn();
    } finally {
      observer?.takeRecords();
      isMutating = false;
    }
  }

  function schedule() {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      onRender();
    });
  }

  return { runMutating, schedule, destroy: () => observer?.disconnect() };
}
