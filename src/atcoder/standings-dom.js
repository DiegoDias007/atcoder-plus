import { extractTaskScreenName } from "./parsers.js";

export function getStandingsTable(doc = document) {
  const tbody =
    doc.getElementById("standings-tbody") ||
    doc.querySelector("#vue-standings table tbody") ||
    doc.querySelector("table.table-bordered tbody");
  if (!tbody) return null;
  const table = tbody.closest("table");
  if (!table) return null;
  return { table, tbody };
}

/**
 * Inspect the <thead> row to locate the Score column, existing Solved header,
 * and ordered taskScreenNames.
 */
export function inspectTableHeader(table) {
  const headerRow = table.querySelector("thead tr");
  if (!headerRow) return null;

  const ths = Array.from(headerRow.children).filter((el) => el.tagName === "TH");
  let scoreIndex = -1;
  let solvedHeaderEl = null;
  const tasks = [];

  for (let i = 0; i < ths.length; i++) {
    const th = ths[i];
    if (th.dataset.auCol === "solved") {
      solvedHeaderEl = th;
      continue;
    }
    const text = (th.textContent || "").trim().toLowerCase();
    if (scoreIndex === -1 && (text === "score" || text === "得点" || text.startsWith("score"))) {
      scoreIndex = i;
      continue;
    }
    const taskLink = th.querySelector('a[href*="/tasks/"]');
    if (taskLink) {
      const taskScreenName = extractTaskScreenName(taskLink.getAttribute("href") || "");
      if (taskScreenName) {
        tasks.push(taskScreenName);
      }
    }
  }

  if (scoreIndex === -1 && ths.length >= 3) {
    scoreIndex = 2;
  }

  return { headerRow, ths, scoreIndex, solvedHeaderEl, tasks };
}

/**
 * Detect if a native row in #standings-tbody is a non-participant favorite row
 * (Rank "-", User name, and a single <td colspan="N">-</td> spanning Score + tasks).
 */
export function isNonParticipantRow(row) {
  if (!row || row.dataset.auUpsolve) return false;
  const cells = Array.from(row.children).filter((el) => el.tagName === "TD");
  return cells.length === 3 && (cells[2].colSpan || 1) > 1;
}

/**
 * Detect if a row is a summary/footer row placed inside tbody (e.g. "First Acceptance"
 * or "Accepted / Tried" where the first cell has colspan >= 2).
 */
export function isSummaryRow(row) {
  const firstCell = row?.firstElementChild;
  return Boolean(firstCell && (firstCell.colSpan || 1) >= 2);
}

/**
 * Determine whether AtCoder's "Favorites Only" mode is currently active.
 */
export function isFavoritesOnlyActive(tbody, vueFavOnly) {
  if (typeof vueFavOnly === "boolean") {
    return vueFavOnly;
  }

  // Fallback 1: check Customize panel checkbox labeled Show favs only / Favorites Only / お気に入りのみ
  if (typeof document !== "undefined") {
    const labels = document.querySelectorAll("#vue-standings label");
    for (const label of labels) {
      const text = (label.textContent || "").trim().toLowerCase();
      if (
        text.includes("show favs only") ||
        text.includes("favs only") ||
        text.includes("favorites only") ||
        text.includes("fav only") ||
        text.includes("お気に入りのみ")
      ) {
        const checkbox = label.querySelector('input[type="checkbox"]');
        if (checkbox) return checkbox.checked;
      }
    }
  }

  // Fallback 2: presence of non-participant favorite rows in tbody
  if (tbody) {
    for (const row of tbody.children) {
      if (isNonParticipantRow(row)) return true;
    }
  }

  return false;
}

/**
 * Collect native favorite usernames currently rendered in tbody, split into
 * contest participants and non-participants.
 */
export function collectFavoriteUserGroups(tbody) {
  const participants = [];
  const nonParticipants = [];
  if (!tbody) return { participants, nonParticipants };

  for (const row of tbody.children) {
    if (row.tagName !== "TR" || row.dataset.auUpsolve || isSummaryRow(row)) continue;
    const userLink = row.querySelector('a[href^="/users/"]');
    const name = userLink
      ? (userLink.textContent || "").trim()
      : (row.children[1]?.textContent || "").trim();
    if (!name || name === "-") continue;
    if (isNonParticipantRow(row)) {
      nonParticipants.push(name);
    } else {
      participants.push(name);
    }
  }

  return { participants, nonParticipants };
}

function extractPrefixNodes(userCell, userLink) {
  if (!userCell) return [];
  const nodes = [];
  for (const child of userCell.childNodes) {
    if (child === userLink || (child.nodeType === Node.ELEMENT_NODE && child.contains(userLink))) {
      break;
    }
    if (child.nodeType === Node.ELEMENT_NODE) {
      if (child.matches('button, input, a, [class*="fav"]')) continue;
      nodes.push(child.cloneNode(true));
    }
  }
  return nodes;
}

function captureDashTemplate(cell) {
  if (!cell || (cell.textContent || "").trim() !== "-") return null;
  const firstEl = cell.firstElementChild;
  let innerNode = null;
  if (firstEl && (firstEl.textContent || "").trim() === "-") {
    innerNode = firstEl.cloneNode(true);
    if (innerNode.tagName === "P") {
      innerNode.classList.add("au-result-line");
    }
  }
  let color = null;
  try {
    color = window.getComputedStyle(firstEl || cell).color || null;
  } catch (_) {
    // Ignore computed style errors in non-browser environments
  }
  return {
    className: cell.className,
    innerNode,
    color,
  };
}

function pickPreferredRatingClass(incoming, existing) {
  if (incoming && incoming !== "user-unrated") return incoming;
  if (existing && existing !== "user-unrated") return existing;
  return incoming || existing || null;
}

/**
 * Harvests native AtCoder standings styles, user decorations (flags, chevrons,
 * rating colors), self-row classes, dash cell templates, and hover search icon
 * from live DOM rows so injected UI stays visually indistinguishable from AtCoder.
 */
export function createNativeStyleHarvester() {
  const userMeta = new Map();
  let selfRowClasses = [];
  let nativeSearchIconNode = null;
  const dashTemplates = { result: null, rank: null };

  function mergeUserMeta(username, patch) {
    if (!username || !patch) return;
    const key = username.toLowerCase();
    const prev = userMeta.get(key) || {};
    userMeta.set(key, {
      displayName: patch.displayName || prev.displayName || username,
      ratingClass: pickPreferredRatingClass(patch.ratingClass, prev.ratingClass),
      flagSrc: patch.flagSrc || prev.flagSrc || null,
      iconSrc: patch.iconSrc || prev.iconSrc || null,
      prefixNodes:
        patch.prefixNodes && patch.prefixNodes.length > 0
          ? patch.prefixNodes
          : prev.prefixNodes || [],
    });
  }

  function harvest(tbody, currentUserScreenName) {
    if (!tbody) return;
    const rows = tbody.querySelectorAll("tr:not([data-au-upsolve])");
    const currentUserKey = currentUserScreenName?.toLowerCase() || null;

    for (const row of rows) {
      const nonParticipant = isNonParticipantRow(row);
      const summary = isSummaryRow(row);

      if (!dashTemplates.rank && nonParticipant) {
        const rankCell = row.querySelector("td.standings-rank");
        const tpl = captureDashTemplate(rankCell);
        if (tpl) dashTemplates.rank = tpl;
      }

      if (!dashTemplates.result && !nonParticipant && !summary) {
        const resultCells = row.querySelectorAll("td.standings-result");
        for (const cell of resultCells) {
          if (cell.dataset.auCol === "solved" || (cell.colSpan || 1) > 1) continue;
          const tpl = captureDashTemplate(cell);
          if (tpl) {
            dashTemplates.result = tpl;
            break;
          }
        }
      }

      if (!nativeSearchIconNode && !nonParticipant && !summary) {
        const subLink = row.querySelector('a[href*="/submissions"][href*="f.User="]');
        const iconEl = subLink?.firstElementChild;
        if (iconEl) {
          nativeSearchIconNode = iconEl.cloneNode(true);
        }
      }

      const userLink = row.querySelector('a[href^="/users/"]');
      if (!userLink) continue;
      const username = (userLink.textContent || "").trim();
      if (!username) continue;
      const key = username.toLowerCase();

      if (currentUserKey && key === currentUserKey && row.classList.length > 0) {
        const nativeClasses = Array.from(row.classList).filter((c) => !c.startsWith("au-"));
        if (nativeClasses.length > 0) {
          selfRowClasses = nativeClasses;
        }
      }

      const colorSpan = userLink.querySelector("span[class*='user-']");
      const rawRatingClass = colorSpan
        ? Array.from(colorSpan.classList).find((c) => c.startsWith("user-")) || null
        : null;
      // Non-participant rows on AtCoder always render as plain black (`user-unrated`);
      // treat that as unknown so hydrated profile colors are never masked or overwritten.
      const ratingClass =
        nonParticipant && rawRatingClass === "user-unrated" ? null : rawRatingClass;
      const flagImg = row.querySelector('img[src*="/flag/"]');
      const flagSrc = flagImg ? flagImg.getAttribute("src") : null;
      const userCell = userLink.closest("td");
      const prefixNodes = extractPrefixNodes(userCell, userLink);

      mergeUserMeta(username, {
        displayName: username,
        ratingClass,
        flagSrc,
        prefixNodes,
      });
    }
  }

  return {
    harvest,
    mergeUserMeta,
    getUserMeta: (username) => userMeta.get(username.toLowerCase()) || null,
    getSelfRowClasses: () => selfRowClasses,
    getDashTemplate: (kind) => dashTemplates[kind] || null,
    getSearchIconNode: () => nativeSearchIconNode,
  };
}

/**
 * Observes AtCoder's Vue standings container with built-in mutation re-entry
 * protection and requestAnimationFrame coalescing.
 */
export function createStandingsObserver({ onDomMutation, onRender }) {
  let isMutating = false;
  let renderScheduled = false;

  const vueRoot = document.getElementById("vue-standings") || document.body;
  const observer = vueRoot
    ? new MutationObserver(() => {
        if (isMutating) return;
        if (onDomMutation) onDomMutation();
        schedule();
      })
    : null;

  if (observer && vueRoot) {
    observer.observe(vueRoot, { childList: true, subtree: true });
  }

  function runMutating(fn) {
    isMutating = true;
    try {
      return fn();
    } finally {
      if (observer) {
        observer.takeRecords();
      }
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

  function destroy() {
    if (observer) observer.disconnect();
  }

  return { runMutating, schedule, destroy };
}
