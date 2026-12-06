import * as Logic from "./logic.js";
import * as Parser from "./parser.js";

function init() {
  const BRIDGE_SOURCE = "atcoder-upsolve-bridge";
  const CONTENT_SOURCE = "atcoder-upsolve-content";
  const CACHE_TTL_MS = 5 * 60 * 1000;
  const PROFILE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_CONCURRENCY = 6;
  const RATE_LIMIT_BACKOFF_MS = 600;
  const MAX_PAGES_PER_USER = 5;
  const domParser = new DOMParser();

  const pathMatch = window.location.pathname.match(/^\/contests\/([^/]+)\/standings(\/([^/?#]+))?/);
  if (!pathMatch) return;
  const contestId = pathMatch[1];
  const isVirtualStandings = pathMatch[3] === "virtual";

  function isPageReload() {
    try {
      const navEntries = performance.getEntriesByType?.("navigation");
      if (navEntries && navEntries.length > 0) {
        return navEntries[0].type === "reload";
      }
      return performance.navigation?.type === 1;
    } catch (_) {
      return false;
    }
  }

  const state = {
    context: {
      contestScreenName: contestId,
      userScreenName: null,
      startTimeMs: null,
      endTimeMs: null,
      favorites: [],
      vueFavOnly: null,
    },
    userMeta: new Map(), // lowercase username -> { ratingClass, flagSrc, iconSrc, prefixNodes, displayName }
    profileRequested: new Set(), // lowercase usernames whose /users/<name> profile was already requested this visit
    selfRowClasses: [], // native highlight class(es) harvested from the logged-in user's row
    nativeSearchIconNode: null, // cloned native AtCoder magnifying glass icon element if present
    dashTemplates: {
      result: null, // { className, innerNode } harvested from a native unattempted task cell
      rank: null, // { className, innerNode } harvested from a native non-participant rank cell
    },
    taskScreenNames: [], // ordered list matching task header columns
    upsolveRows: [],
    loading: false,
    hasFetchedThisPage: false, // once fetched, stay static until manual page reload
    contextReceived: false,
    contextWaitExpired: false,
    bypassCacheOnce: isPageReload(),
    observer: null,
    isMutating: false,
    fetchGeneration: 0,
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function requestBridgeContext() {
    window.postMessage({ source: CONTENT_SOURCE, type: "REQUEST_CONTEXT" }, window.location.origin);
  }

  function getStandingsTable() {
    const tbody =
      document.getElementById("standings-tbody") ||
      document.querySelector("#vue-standings table tbody") ||
      document.querySelector("table.table-bordered tbody");
    if (!tbody) return null;
    const table = tbody.closest("table");
    if (!table) return null;
    return { table, tbody };
  }

  /**
   * Find the visual column index of the "Score" header and extract taskScreenNames
   * from the <thead> row.
   */
  function inspectTableHeader(table) {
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
        const taskScreenName = Parser.extractTaskScreenName(taskLink.getAttribute("href") || "");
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
   * Ensure the "Solved" column exists right next to "Score" in <thead>,
   * every row in <tbody>, and any summary rows in <tfoot>.
   */
  function syncSolvedColumn(table, tbody) {
    const info = inspectTableHeader(table);
    if (!info || info.scoreIndex === -1) return null;

    const { headerRow, scoreIndex, solvedHeaderEl, tasks } = info;
    if (tasks.length > 0) {
      state.taskScreenNames = tasks;
    }

    // 1. Ensure header <th> exists right after Score <th>
    let solvedColVisualIndex = scoreIndex + 1;
    if (!solvedHeaderEl) {
      const scoreTh = headerRow.children[scoreIndex];
      if (!scoreTh) return null;
      const th = document.createElement("th");
      th.className = "no-break au-solved-th";
      th.dataset.auCol = "solved";
      th.title = "Number of accepted problems";
      th.textContent = "Solved";
      scoreTh.insertAdjacentElement("afterend", th);
    } else {
      const thList = Array.from(headerRow.children);
      solvedColVisualIndex = thList.indexOf(solvedHeaderEl);
    }

    const totalCols = Array.from(headerRow.children).reduce(
      (sum, th) => sum + (th.colSpan || 1),
      0
    );

    // 2. Sync every native row in tbody
    const rows = Array.from(tbody.children).filter(
      (el) => el.tagName === "TR" && !el.dataset.auUpsolve
    );

    for (const row of rows) {
      syncRowSolvedCell(row, scoreIndex, solvedColVisualIndex);
    }

    // 3. Sync tfoot rows if present (e.g., First Acceptance / AC / Try)
    const tfootRows = table.querySelectorAll("tfoot tr");
    for (const row of tfootRows) {
      syncFooterRowSolvedCell(row, scoreIndex, solvedColVisualIndex);
    }

    return { totalCols, scoreIndex, solvedColVisualIndex };
  }

  /**
   * Detect if a native row in #standings-tbody is a non-participant favorite row
   * (Rank "-", User name, and a single <td colspan="N">-</td> spanning Score + tasks).
   */
  function isNonParticipantRow(row) {
    if (!row || row.dataset.auUpsolve) return false;
    const cells = Array.from(row.children).filter((el) => el.tagName === "TD");
    if (cells.length === 3 && (cells[2].colSpan || 1) > 1) {
      return true;
    }
    return false;
  }

  /**
   * Detect if a row is a summary/footer row placed inside tbody (e.g. "First Acceptance"
   * or "Accepted / Tried" where the first cell has colspan >= 2).
   */
  function isSummaryRow(row) {
    const firstCell = row.firstElementChild;
    return Boolean(firstCell && (firstCell.colSpan || 1) >= 2);
  }

  function syncRowSolvedCell(row, scoreIndex, solvedColVisualIndex) {
    if (isSummaryRow(row)) {
      syncFooterRowSolvedCell(row, scoreIndex, solvedColVisualIndex);
      return;
    }

    const cells = Array.from(row.children).filter((el) => el.tagName === "TD");
    if (cells.length === 0) return;

    // Non-participant favorite row: Rank | User | <td colspan="N">-</td>
    if (isNonParticipantRow(row)) {
      const spanCell = cells[2];
      if (!spanCell.dataset.auOrigColspan) {
        spanCell.dataset.auOrigColspan = String(spanCell.colSpan || 1);
      }
      const targetSpan = Number(spanCell.dataset.auOrigColspan) + 1;
      if (spanCell.colSpan !== targetSpan) {
        spanCell.colSpan = targetSpan;
      }
      return;
    }

    // Normal participant row
    const existingSolvedCell = row.querySelector('td[data-au-col="solved"]');
    const scoreCell = cells[scoreIndex];
    if (!scoreCell) return;

    // Count solved problems by checking task cells for .standings-ac
    let solvedCount = 0;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (i <= scoreIndex || cell.dataset.auCol === "solved") continue;
      const acSpan = cell.querySelector(".standings-ac");
      if (acSpan && (acSpan.textContent || "").trim().length > 0) {
        solvedCount++;
      }
    }

    if (existingSolvedCell) {
      const span = existingSolvedCell.querySelector(".au-solved-num");
      const nextText = String(solvedCount);
      if (span && span.textContent !== nextText) {
        span.textContent = nextText;
      }
    } else {
      const td = document.createElement("td");
      td.className = "standings-result au-solved-cell";
      td.dataset.auCol = "solved";
      const p = document.createElement("p");
      p.className = "au-result-line";
      const span = document.createElement("span");
      span.className = "au-solved-num";
      span.textContent = String(solvedCount);
      p.appendChild(span);
      td.appendChild(p);
      scoreCell.insertAdjacentElement("afterend", td);
    }
  }

  function syncFooterRowSolvedCell(row, scoreIndex) {
    if (row.querySelector('td[data-au-col="solved"]')) return;

    const cells = Array.from(row.children).filter(
      (el) => el.tagName === "TD" || el.tagName === "TH"
    );
    let visualCol = 0;
    for (const cell of cells) {
      const span = cell.colSpan || 1;
      const start = visualCol;
      const end = visualCol + span - 1;

      // If this cell spans across the Score column into the task columns, widen its colspan by 1
      if (start <= scoreIndex && end > scoreIndex) {
        if (!cell.dataset.auOrigColspan) {
          cell.dataset.auOrigColspan = String(span);
        }
        cell.colSpan = Number(cell.dataset.auOrigColspan) + 1;
        return;
      }

      // If this cell ends right at the Score column, insert an empty Solved cell after it
      if (end === scoreIndex) {
        const td = document.createElement("td");
        td.className = "standings-result au-solved-cell";
        td.dataset.auCol = "solved";
        td.textContent = "-";
        cell.insertAdjacentElement("afterend", td);
        return;
      }

      visualCol += span;
    }
  }

  /**
   * Determine whether AtCoder's "Favorites Only" mode is currently active.
   */
  function isFavoritesOnlyActive(tbody) {
    if (typeof state.context.vueFavOnly === "boolean") {
      return state.context.vueFavOnly;
    }

    // Fallback 1: check Customize panel checkbox labeled Show favs only / Favorites Only / お気に入りのみ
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

    // Fallback 2: presence of non-participant favorite rows in tbody
    if (tbody) {
      for (const row of tbody.children) {
        if (isNonParticipantRow(row)) return true;
      }
    }

    return false;
  }

  /**
   * Clone decorative prefix elements (country flag, rating chevron/crown) that appear
   * before the username link in a native AtCoder standings row.
   */
  function extractPrefixNodes(userCell, userLink) {
    if (!userCell) return [];
    const nodes = [];
    for (const child of userCell.childNodes) {
      if (
        child === userLink ||
        (child.nodeType === Node.ELEMENT_NODE && child.contains(userLink))
      ) {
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

  function applyDashCell(td, kind, fallbackClassName) {
    const tpl = state.dashTemplates[kind];
    if (tpl) {
      td.className = tpl.className || fallbackClassName;
      if (tpl.innerNode) {
        const clone = tpl.innerNode.cloneNode(true);
        if (tpl.color) clone.style.color = tpl.color;
        td.appendChild(clone);
      } else {
        const span = document.createElement("span");
        span.className = "au-dash";
        if (tpl.color) span.style.color = tpl.color;
        span.textContent = "-";
        td.appendChild(span);
      }
      return;
    }

    td.className = fallbackClassName;
    if (kind === "result") {
      const p = document.createElement("p");
      p.className = "au-result-line au-dash";
      p.textContent = "-";
      td.appendChild(p);
    } else {
      const span = document.createElement("span");
      span.className = "au-dash";
      span.textContent = "-";
      td.appendChild(span);
    }
  }

  /**
   * Harvest rating color classes, flags, rating icons, dash templates, and self-row classes from native DOM rows.
   */
  function harvestUserMetaFromDom(tbody) {
    if (!tbody) return;
    const rows = tbody.querySelectorAll("tr:not([data-au-upsolve])");
    const currentUserKey = state.context.userScreenName?.toLowerCase() || null;

    for (const row of rows) {
      if (!state.dashTemplates.rank && isNonParticipantRow(row)) {
        const rankCell = row.querySelector("td.standings-rank");
        const tpl = captureDashTemplate(rankCell);
        if (tpl) state.dashTemplates.rank = tpl;
      }

      if (!state.dashTemplates.result && !isNonParticipantRow(row) && !isSummaryRow(row)) {
        const resultCells = row.querySelectorAll("td.standings-result");
        for (const cell of resultCells) {
          if (cell.dataset.auCol === "solved" || (cell.colSpan || 1) > 1) continue;
          const tpl = captureDashTemplate(cell);
          if (tpl) {
            state.dashTemplates.result = tpl;
            break;
          }
        }
      }

      if (!state.nativeSearchIconNode && !isNonParticipantRow(row) && !isSummaryRow(row)) {
        const subLink = row.querySelector('a[href*="/submissions"][href*="f.User="]');
        const iconEl = subLink?.firstElementChild;
        if (iconEl) {
          state.nativeSearchIconNode = iconEl.cloneNode(true);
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
          state.selfRowClasses = nativeClasses;
        }
      }

      const isNonParticipant = isNonParticipantRow(row);
      const colorSpan = userLink.querySelector("span[class*='user-']");
      const rawRatingClass = colorSpan
        ? Array.from(colorSpan.classList).find((c) => c.startsWith("user-")) || null
        : null;
      // Non-participant rows on AtCoder always render as plain black (`user-unrated`);
      // treat that as unknown so hydrated profile colors are never masked or overwritten.
      const ratingClass =
        isNonParticipant && rawRatingClass === "user-unrated" ? null : rawRatingClass;
      const flagImg = row.querySelector('img[src*="/flag/"]');
      const flagSrc = flagImg ? flagImg.getAttribute("src") : null;
      const userCell = userLink.closest("td");
      const prefixNodes = extractPrefixNodes(userCell, userLink);

      const prev = state.userMeta.get(key) || {};
      const nextRatingClass =
        ratingClass && ratingClass !== "user-unrated"
          ? ratingClass
          : prev.ratingClass && prev.ratingClass !== "user-unrated"
            ? prev.ratingClass
            : ratingClass || prev.ratingClass || null;
      state.userMeta.set(key, {
        displayName: username,
        ratingClass: nextRatingClass,
        flagSrc: flagSrc || prev.flagSrc || null,
        iconSrc: prev.iconSrc || null,
        prefixNodes: prefixNodes.length > 0 ? prefixNodes : prev.prefixNodes || [],
      });
    }
  }

  function getProfileCacheKey(username) {
    return `au_user_profile_v1_${username.toLowerCase()}`;
  }

  function readProfileCache(username) {
    try {
      const raw = localStorage.getItem(getProfileCacheKey(username));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || Date.now() - parsed.savedAt > PROFILE_CACHE_TTL_MS) return null;
      return parsed.profile || null;
    } catch (_) {
      return null;
    }
  }

  function writeProfileCache(username, profile) {
    try {
      localStorage.setItem(
        getProfileCacheKey(username),
        JSON.stringify({ savedAt: Date.now(), profile })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function applyProfileMeta(username, profile) {
    if (!profile) return;
    const key = username.toLowerCase();
    const prev = state.userMeta.get(key) || {};
    const nextRatingClass =
      profile.ratingClass && profile.ratingClass !== "user-unrated"
        ? profile.ratingClass
        : prev.ratingClass || profile.ratingClass || null;
    state.userMeta.set(key, {
      displayName: prev.displayName || username,
      ratingClass: nextRatingClass,
      flagSrc: prev.flagSrc || profile.flagSrc || null,
      iconSrc: prev.iconSrc || profile.iconSrc || null,
      prefixNodes: prev.prefixNodes || [],
    });
  }

  /**
   * For upsolved users who did not participate in-contest (and therefore lack rating color,
   * flag, or rating icon from the standings DOM), hydrate their profile from localStorage
   * cache or `/users/<username>`.
   */
  function hydrateMissingUserProfiles(rows) {
    for (const row of rows) {
      const key = row.username.toLowerCase();
      const meta = state.userMeta.get(key);
      const hasNativeDecorations = Boolean(meta?.prefixNodes?.length > 0 && meta?.ratingClass);
      const hasProfileDecorations = Boolean(meta?.ratingClass && (meta?.flagSrc || meta?.iconSrc));
      if (hasNativeDecorations || hasProfileDecorations) continue;

      if (state.profileRequested.has(key)) continue;
      state.profileRequested.add(key);

      const cached = readProfileCache(row.username);
      if (cached) {
        applyProfileMeta(row.username, cached);
        scheduleStreamRender();
        continue;
      }

      fetch(`/users/${encodeURIComponent(row.username)}`, { credentials: "same-origin" })
        .then((resp) => (resp.ok ? resp.text() : null))
        .then((html) => {
          if (!html) return;
          const doc = domParser.parseFromString(html, "text/html");
          const profile = Parser.parseUserProfileDocument(doc, row.username);
          writeProfileCache(row.username, profile);
          applyProfileMeta(row.username, profile);
          scheduleStreamRender();
        })
        .catch(() => {
          // Non-fatal: fallback styling remains usable
        });
    }
  }

  function getCacheKey() {
    return `au_upsolve_v3_${contestId}`;
  }

  function readCache(targetUsers) {
    try {
      const raw = sessionStorage.getItem(getCacheKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || Date.now() - parsed.savedAt > CACHE_TTL_MS) return null;
      const expectedKey = [...targetUsers]
        .map((u) => u.toLowerCase())
        .sort()
        .join(",");
      if (parsed.usersKey !== expectedKey) return null;
      return parsed.rows;
    } catch (_) {
      return null;
    }
  }

  function writeCache(targetUsers, rows) {
    try {
      const usersKey = [...targetUsers]
        .map((u) => u.toLowerCase())
        .sort()
        .join(",");
      sessionStorage.setItem(
        getCacheKey(),
        JSON.stringify({ savedAt: Date.now(), usersKey, rows })
      );
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  /**
   * Fetch all out-of-contest submissions for a single user in this contest.
   * Stops pagination as soon as submissions reach <= endTimeMs.
   */
  async function fetchUserOutOfContestSubmissions(username, endTimeMs) {
    const collected = [];

    for (let page = 1; page <= MAX_PAGES_PER_USER; page++) {
      const url = `/contests/${encodeURIComponent(contestId)}/submissions?f.User=${encodeURIComponent(username)}&page=${page}`;
      let resp = await fetch(url, { credentials: "same-origin" });
      if (resp.status === 429) {
        await sleep(RATE_LIMIT_BACKOFF_MS);
        resp = await fetch(url, { credentials: "same-origin" });
      }
      if (!resp.ok) break;

      const html = await resp.text();
      const doc = domParser.parseFromString(html, "text/html");
      const { submissions, hasNextPage, userRatingClass } = Parser.parseSubmissionsDocument(doc);
      if (userRatingClass) {
        const key = username.toLowerCase();
        const prev = state.userMeta.get(key) || {};
        if (!prev.ratingClass) {
          state.userMeta.set(key, {
            displayName: prev.displayName || username,
            ratingClass: userRatingClass,
            flagSrc: prev.flagSrc || null,
            prefixNodes: prev.prefixNodes || [],
          });
        }
      }
      if (submissions.length === 0) break;

      let reachedContestPeriod = false;
      for (const sub of submissions) {
        if (sub.timestampMs > endTimeMs) {
          collected.push(sub);
        } else {
          reachedContestPeriod = true;
        }
      }

      if (reachedContestPeriod || !hasNextPage) {
        break;
      }
    }

    return collected;
  }

  let streamRenderScheduled = false;
  function scheduleStreamRender() {
    if (streamRenderScheduled) return;
    streamRenderScheduled = true;
    requestAnimationFrame(() => {
      streamRenderScheduled = false;
      renderAll();
    });
  }

  async function loadUpsolveData() {
    if (state.hasFetchedThisPage || state.loading) {
      return;
    }

    // Wait briefly for page-bridge context so we have the complete favorites list on the first fetch
    if (!state.contextReceived && !state.contextWaitExpired) {
      return;
    }

    const endTimeMs = state.context.endTimeMs || Parser.parseContestEndTimeFromDom(document);
    if (!endTimeMs || Date.now() <= endTimeMs) {
      // Contest has not ended yet
      return;
    }

    const domParticipants = [];
    const domNonParticipants = [];
    const foundTable = getStandingsTable();
    if (foundTable && isFavoritesOnlyActive(foundTable.tbody)) {
      for (const row of foundTable.tbody.children) {
        if (row.tagName !== "TR" || row.dataset.auUpsolve || isSummaryRow(row)) continue;
        const userLink = row.querySelector('a[href^="/users/"]');
        const name = userLink
          ? (userLink.textContent || "").trim()
          : (row.children[1]?.textContent || "").trim();
        if (!name || name === "-") continue;
        if (isNonParticipantRow(row)) {
          domNonParticipants.push(name);
        } else {
          domParticipants.push(name);
        }
      }
    }

    // Prioritize current user and contest participants first so likely upsolvers appear immediately
    const targetUsers = Logic.buildTargetUsers(
      [...domParticipants, ...state.context.favorites, ...domNonParticipants],
      state.context.userScreenName
    );
    if (targetUsers.length === 0) return;

    state.hasFetchedThisPage = true;

    const shouldBypassCache = state.bypassCacheOnce;
    state.bypassCacheOnce = false;

    if (!shouldBypassCache) {
      const cached = readCache(targetUsers);
      if (cached) {
        state.upsolveRows = cached;
        renderAll();
        hydrateMissingUserProfiles(state.upsolveRows);
        return;
      }
    }

    const gen = ++state.fetchGeneration;
    state.loading = true;

    const allowedTasks = state.taskScreenNames.length > 0 ? new Set(state.taskScreenNames) : null;
    const aggregated = [];
    let nextIndex = 0;

    async function worker() {
      while (nextIndex < targetUsers.length) {
        if (gen !== state.fetchGeneration) return;
        const user = targetUsers[nextIndex++];
        try {
          const subs = await fetchUserOutOfContestSubmissions(user, endTimeMs);
          if (gen !== state.fetchGeneration) return;
          const item = Logic.aggregateUserUpsolves(user, subs, endTimeMs, allowedTasks);
          if (item?.hasAnyActivity) {
            aggregated.push(item);
            state.upsolveRows = Logic.sortUpsolveRows(aggregated);
            hydrateMissingUserProfiles([item]);
            scheduleStreamRender();
          }
        } catch (_) {
          // Ignore individual user fetch errors so remaining users still load
        }
      }
    }

    try {
      const workerCount = Math.min(MAX_CONCURRENCY, targetUsers.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (gen !== state.fetchGeneration) return;
      state.upsolveRows = Logic.sortUpsolveRows(aggregated);
      writeCache(targetUsers, state.upsolveRows);
    } finally {
      if (gen === state.fetchGeneration) {
        state.loading = false;
        renderAll();
      }
    }
  }

  function removeUpsolveRows(tbody) {
    const existing = tbody.querySelectorAll('tr[data-au-upsolve="true"]');
    for (const el of existing) {
      el.remove();
    }
  }

  function buildUpsolveUserRow(row, totalCols) {
    const tr = document.createElement("tr");
    tr.className = "au-upsolve-row";
    tr.dataset.auUpsolve = "true";

    const isSelf =
      state.context.userScreenName &&
      row.username.toLowerCase() === state.context.userScreenName.toLowerCase();
    if (isSelf) {
      const selfClasses = state.selfRowClasses.length > 0 ? state.selfRowClasses : ["warning"];
      tr.classList.add(...selfClasses);
    }

    // 1. Rank cell: "-" (matches native AtCoder non-participant rows)
    const rankTd = document.createElement("td");
    applyDashCell(rankTd, "rank", "standings-rank");
    tr.appendChild(rankTd);

    // 2. User cell: [native flag & rating icon] * username
    const userTd = document.createElement("td");
    userTd.className = "standings-username";
    const meta = state.userMeta.get(row.username.toLowerCase());

    if (meta?.prefixNodes?.length > 0) {
      for (const node of meta.prefixNodes) {
        userTd.appendChild(node.cloneNode(true));
        userTd.appendChild(document.createTextNode(" "));
      }
    } else {
      if (meta?.flagSrc) {
        const img = document.createElement("img");
        img.src = meta.flagSrc;
        img.alt = "";
        userTd.appendChild(img);
        userTd.appendChild(document.createTextNode(" "));
      }
      if (meta?.iconSrc) {
        const iconImg = document.createElement("img");
        iconImg.src = meta.iconSrc;
        iconImg.alt = "";
        userTd.appendChild(iconImg);
        userTd.appendChild(document.createTextNode(" "));
      }
    }

    const star = document.createElement("span");
    star.className = "au-practice-star";
    star.title = "Out of contest / Upsolved";
    star.textContent = "*";
    userTd.appendChild(star);

    const displayName = meta?.displayName || row.username;
    const userLink = document.createElement("a");
    userLink.className = "username";
    userLink.href = `/users/${encodeURIComponent(row.username)}`;
    const userSpan = document.createElement("span");
    userSpan.className = meta?.ratingClass || "user-unrated";
    userSpan.textContent = displayName;
    userLink.appendChild(userSpan);
    userTd.appendChild(userLink);

    // Hover magnifying glass link to all contest submissions for this user (matches native standings)
    const subsLink = document.createElement("a");
    subsLink.className = "au-submissions-link";
    subsLink.href = `/contests/${encodeURIComponent(contestId)}/submissions?f.User=${encodeURIComponent(row.username)}`;
    subsLink.title = `view ${displayName}'s submissions`;
    if (state.nativeSearchIconNode) {
      subsLink.appendChild(state.nativeSearchIconNode.cloneNode(true));
    } else {
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("class", "au-search-svg");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("width", "13");
      svg.setAttribute("height", "13");
      svg.setAttribute("aria-hidden", "true");
      const circle = document.createElementNS(svgNS, "circle");
      circle.setAttribute("cx", "6.5");
      circle.setAttribute("cy", "6.5");
      circle.setAttribute("r", "4.5");
      circle.setAttribute("fill", "none");
      circle.setAttribute("stroke", "currentColor");
      circle.setAttribute("stroke-width", "1.8");
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", "10");
      line.setAttribute("y1", "10");
      line.setAttribute("x2", "14.2");
      line.setAttribute("y2", "14.2");
      line.setAttribute("stroke", "currentColor");
      line.setAttribute("stroke-width", "2");
      line.setAttribute("stroke-linecap", "round");
      svg.appendChild(circle);
      svg.appendChild(line);
      subsLink.appendChild(svg);
    }
    userTd.appendChild(subsLink);
    tr.appendChild(userTd);

    // 3. Score cell: totalScore (totalWrong)
    const scoreTd = document.createElement("td");
    scoreTd.className = "standings-result";
    const scoreP = document.createElement("p");
    scoreP.className = "au-result-line";
    const scoreSpan = document.createElement("span");
    scoreSpan.className = "standings-score";
    scoreSpan.textContent = String(row.totalScore);
    scoreP.appendChild(scoreSpan);
    if (row.totalWrong > 0) {
      scoreP.appendChild(document.createTextNode(" "));
      const waSpan = document.createElement("span");
      waSpan.className = "standings-wa";
      waSpan.textContent = `(${row.totalWrong})`;
      scoreP.appendChild(waSpan);
    }
    scoreTd.appendChild(scoreP);
    tr.appendChild(scoreTd);

    // 4. Solved cell
    const solvedTd = document.createElement("td");
    solvedTd.className = "standings-result au-solved-cell";
    solvedTd.dataset.auCol = "solved";
    const solvedP = document.createElement("p");
    solvedP.className = "au-result-line";
    const solvedSpan = document.createElement("span");
    solvedSpan.className = "au-solved-num";
    solvedSpan.textContent = String(row.solvedCount);
    solvedP.appendChild(solvedSpan);
    solvedTd.appendChild(solvedP);
    tr.appendChild(solvedTd);

    // 5. Task cells (A, B, C, ...)
    for (const taskScreenName of state.taskScreenNames) {
      const taskTd = document.createElement("td");
      taskTd.className = "standings-result";
      const res = row.taskResults[taskScreenName];

      if (!res) {
        applyDashCell(taskTd, "result", "standings-result");
      } else {
        const taskP = document.createElement("p");
        taskP.className = "au-result-line";

        if (res.accepted) {
          const link = document.createElement("a");
          link.className = "au-cell-link";
          link.href =
            res.submissionUrl ||
            `/contests/${encodeURIComponent(contestId)}/submissions?f.Task=${encodeURIComponent(taskScreenName)}&f.User=${encodeURIComponent(row.username)}`;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.title = `View ${row.username}'s latest AC submission`;

          const acSpan = document.createElement("span");
          acSpan.className = "standings-ac";
          acSpan.textContent = String(res.score);
          link.appendChild(acSpan);

          if (res.wrongCount > 0) {
            link.appendChild(document.createTextNode(" "));
            const waSpan = document.createElement("span");
            waSpan.className = "standings-wa";
            waSpan.textContent = `(${res.wrongCount})`;
            link.appendChild(waSpan);
          }

          taskP.appendChild(link);
        } else if (res.wrongCount > 0) {
          const waSpan = document.createElement("span");
          waSpan.className = "standings-wa";
          waSpan.textContent = `(${res.wrongCount})`;
          taskP.appendChild(waSpan);
        }

        taskTd.appendChild(taskP);
      }

      tr.appendChild(taskTd);
    }

    // 6. Pad trailing cells if third-party extensions (e.g. ac-predictor) added extra columns
    const renderedCols = 4 + state.taskScreenNames.length;
    for (let extra = renderedCols; extra < totalCols; extra++) {
      const padTd = document.createElement("td");
      applyDashCell(padTd, "result", "standings-result");
      tr.appendChild(padTd);
    }

    return tr;
  }

  function syncHiddenNonParticipantRows(tbody, hiddenUsersSet) {
    for (const row of tbody.children) {
      if (row.tagName !== "TR" || row.dataset.auUpsolve) continue;
      if (!isNonParticipantRow(row)) {
        row.classList.remove("au-hidden-row");
        continue;
      }
      const userLink = row.querySelector('a[href^="/users/"]');
      const name = (userLink ? userLink.textContent : row.children[1]?.textContent || "").trim();
      const shouldHide = Boolean(name && hiddenUsersSet.has(name.toLowerCase()));
      row.classList.toggle("au-hidden-row", shouldHide);
    }
  }

  function renderAll() {
    const found = getStandingsTable();
    if (!found) return;
    const { table, tbody } = found;

    state.isMutating = true;
    try {
      const colInfo = syncSolvedColumn(table, tbody);
      if (!colInfo) return;

      harvestUserMetaFromDom(tbody);
      removeUpsolveRows(tbody);

      const endTimeMs = state.context.endTimeMs || Parser.parseContestEndTimeFromDom(document);
      const contestEnded = Boolean(endTimeMs && Date.now() > endTimeMs);
      const favOnly = isFavoritesOnlyActive(tbody);

      if (isVirtualStandings || !contestEnded || !favOnly || state.upsolveRows.length === 0) {
        syncHiddenNonParticipantRows(tbody, new Set());
        return;
      }

      // Hide bottom non-participant "-" rows for users who already appear in the upsolved list
      const upsolvedUsers = new Set(state.upsolveRows.map((r) => r.username.toLowerCase()));
      syncHiddenNonParticipantRows(tbody, upsolvedUsers);

      // Find insertion anchor: right above the first non-participant "-" row
      // (or right above any footer summary row inside tbody)
      let anchor = null;
      for (const child of tbody.children) {
        if (child.tagName !== "TR" || child.dataset.auUpsolve) continue;
        if (isNonParticipantRow(child) || isSummaryRow(child)) {
          anchor = child;
          break;
        }
      }

      const fragment = document.createDocumentFragment();
      for (const row of state.upsolveRows) {
        fragment.appendChild(buildUpsolveUserRow(row, colInfo.totalCols));
      }

      if (anchor) {
        tbody.insertBefore(fragment, anchor);
      } else {
        tbody.appendChild(fragment);
      }
    } finally {
      // Flush mutation records caused by our own DOM updates so the observer doesn't loop
      if (state.observer) {
        state.observer.takeRecords();
      }
      state.isMutating = false;
    }
  }

  let renderScheduled = false;
  function scheduleRenderAndCheckLoad() {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      renderAll();

      const found = getStandingsTable();
      if (found && !isVirtualStandings && isFavoritesOnlyActive(found.tbody)) {
        loadUpsolveData();
      }
    });
  }

  function attachObserver() {
    const vueRoot = document.getElementById("vue-standings") || document.body;
    if (!vueRoot) return;

    state.observer = new MutationObserver(() => {
      if (state.isMutating) return;
      // Re-request vueFavOnly state in case the user toggled Favorites Only
      requestBridgeContext();
      scheduleRenderAndCheckLoad();
    });

    state.observer.observe(vueRoot, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== BRIDGE_SOURCE || data.type !== "CONTEXT") return;

    const payload = data.payload || {};
    state.contextReceived = true;
    state.context = {
      ...state.context,
      ...payload,
      contestScreenName: payload.contestScreenName || contestId,
    };

    scheduleRenderAndCheckLoad();
  });

  // Fallback timer in case MAIN-world bridge context is delayed
  setTimeout(() => {
    if (!state.contextReceived) {
      state.contextWaitExpired = true;
      scheduleRenderAndCheckLoad();
    }
  }, 400);

  // Boot
  attachObserver();
  requestBridgeContext();
  scheduleRenderAndCheckLoad();
}

init();
