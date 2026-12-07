import { el } from "../../shared/dom.js";
import { resolveProfileUsername } from "../activity-heatmap/index.js";
import { DEFAULT_PAGE_SIZE, paginateSubmissions, sortSubmissions } from "./filter.js";
import { createUserSubmissionsView } from "./renderer.js";

const SUBMISSIONS_HASH = "#submissions";

export const findUserNavTabs = (doc = document) =>
  doc?.getElementById?.("user-nav-tabs") || doc?.querySelector?.("ul.nav-tabs") || null;

function findTabByPattern(navTabs, re) {
  for (const link of navTabs?.querySelectorAll?.("li > a[href]") || []) {
    if (re.test(link.getAttribute("href") || "")) return link.parentElement;
  }
  return null;
}

export function mountUserSubmissionsFeature({
  urlHandle,
  isHistoryPage = false,
  problemsClient,
  onProfileTabActivated = null,
  doc = document,
  win = typeof window !== "undefined" ? window : null,
} = {}) {
  const navTabs = findUserNavTabs(doc);
  if (!navTabs || navTabs.querySelector?.(".au-submissions-tab")) return null;
  const username = resolveProfileUsername(doc, urlHandle);
  if (!username) return null;

  const tabLink = el(
    "a",
    { href: `/users/${encodeURIComponent(username)}${SUBMISSIONS_HASH}` },
    [
      el("span", { className: "glyphicon glyphicon-list", "aria-hidden": "true" }, null, doc),
      " Submissions",
    ],
    doc
  );
  const tabLi = el("li", { className: "au-submissions-tab" }, tabLink, doc);

  const historyTab = findTabByPattern(navTabs, /\/users\/[^/]+\/history/);
  if (historyTab?.nextSibling) navTabs.insertBefore(tabLi, historyTab.nextSibling);
  else navTabs.appendChild(tabLi);

  if (isHistoryPage) return { tabLi, tabLink };

  const mainContainer = doc.getElementById?.("main-container");
  if (!mainContainer) return { tabLi, tabLink };

  const navContainer = navTabs.parentElement;
  const profileTab = findTabByPattern(navTabs, /^\/users\/[^/?#]+\/?$/);

  let isActive = false;
  let hasLoadedOnce = false;
  let activeController = null;
  const cachedRecord = problemsClient.readCachedUserSubmissions(username);
  let submissions = cachedRecord?.submissions || [];
  let oldestLoadedSecond = cachedRecord?.oldestLoadedSecond ?? null;
  let problemTitles = problemsClient.readCachedProblemTitles()?.titles || {};
  let sort = { sortBy: "epoch_second", sortDir: "desc" };
  let cachedSortRef = null;
  let cachedSortKey = "";
  let cachedSorted = [];
  let currentPage = 1;
  let isLoading = false;
  let errorMessage = null;

  const view = createUserSubmissionsView({
    doc,
    onSortChange: (colKey) => {
      sort = {
        sortBy: colKey,
        sortDir: sort.sortBy === colKey && sort.sortDir === "desc" ? "asc" : "desc",
      };
      currentPage = 1;
      paint();
    },
    onPageChange: (nextPage) => {
      currentPage = nextPage;
      paint();
    },
    onLoadOlder: ({ advancePage = false } = {}) => loadOlder({ advancePage }),
    onRefresh: () => loadData({ forceRefresh: true }),
  });

  const panelHost = el(
    "div",
    { className: "col-sm-12 au-submissions-host", style: { display: "none" } },
    view.root,
    doc
  );
  if (navContainer?.nextSibling && navContainer.parentElement) {
    navContainer.parentElement.insertBefore(panelHost, navContainer.nextSibling);
  } else if (navContainer?.parentElement) {
    navContainer.parentElement.appendChild(panelHost);
  } else {
    mainContainer.appendChild(panelHost);
  }

  function toggleProfileSiblings(hide) {
    const parent = panelHost.parentElement;
    if (!parent) return;
    let node = navContainer ? navContainer.nextElementSibling : parent.firstElementChild;
    while (node) {
      if (node !== panelHost) node.style.display = hide ? "none" : "";
      node = node.nextElementSibling;
    }
  }

  function syncFromCache() {
    const latest = problemsClient.readCachedUserSubmissions(username);
    if (latest) {
      submissions = latest.submissions || [];
      oldestLoadedSecond = latest.oldestLoadedSecond ?? oldestLoadedSecond;
    }
    const latestTitles = problemsClient.readCachedProblemTitles()?.titles;
    if (latestTitles) problemTitles = latestTitles;
  }

  function paint() {
    const key = `${sort.sortBy}:${sort.sortDir}`;
    if (cachedSortRef !== submissions || cachedSortKey !== key) {
      cachedSortRef = submissions;
      cachedSortKey = key;
      cachedSorted =
        sort.sortBy === "epoch_second" && sort.sortDir === "desc"
          ? submissions
          : sortSubmissions(submissions, sort);
    }
    const pageResult = paginateSubmissions(cachedSorted, currentPage, DEFAULT_PAGE_SIZE);
    currentPage = pageResult.page;
    view.render({
      pageResult,
      totalAllCount: submissions.length,
      hasMoreOlder: oldestLoadedSecond !== 0,
      sort,
      problemTitles,
      loading: isLoading,
      error: errorMessage,
    });
  }

  function applyRecord(record) {
    if (!record) return;
    submissions = record.submissions || [];
    oldestLoadedSecond = record.oldestLoadedSecond ?? oldestLoadedSecond;
  }

  async function loadData({ forceRefresh = false } = {}) {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    errorMessage = null;
    syncFromCache();
    paint();

    try {
      const titlesPromise = problemsClient
        .ensureProblemTitlesLoaded({ forceRefresh: false, signal: controller.signal })
        .then((res) => {
          if (!controller.signal.aborted && res?.titles) {
            problemTitles = res.titles;
            paint();
          }
        })
        .catch(() => {});

      const subsRes = await problemsClient.ensureRecentUserSubmissionsLoaded(username, {
        minCount: DEFAULT_PAGE_SIZE,
        forceRefresh,
        signal: controller.signal,
        onFetchStart: () => {
          if (activeController !== controller) return;
          isLoading = true;
          paint();
        },
        onProgress: (record) => {
          if (controller.signal.aborted) return;
          applyRecord(record);
          paint();
        },
      });
      if (controller.signal.aborted) return;
      applyRecord(subsRes.record);
      if (!subsRes.ok) {
        errorMessage =
          submissions.length > 0
            ? "Could not refresh all submissions from AtCoder Problems. Showing cached results."
            : "Failed to load submissions from AtCoder Problems. Please try again.";
      }
      await titlesPromise;
    } catch (err) {
      if (err?.name === "AbortError") return;
      errorMessage = "Failed to load submissions from AtCoder Problems.";
    } finally {
      if (activeController === controller) {
        isLoading = false;
        paint();
      }
    }
  }

  async function loadOlder({ advancePage = false } = {}) {
    if (oldestLoadedSecond === 0 || isLoading) return;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    errorMessage = null;
    isLoading = true;
    const prevCount = submissions.length;
    paint();

    try {
      const subsRes = await problemsClient.loadOlderUserSubmissions(username, {
        targetAdditional: DEFAULT_PAGE_SIZE,
        signal: controller.signal,
        onProgress: (record) => {
          if (controller.signal.aborted) return;
          applyRecord(record);
          paint();
        },
      });
      if (controller.signal.aborted) return;
      applyRecord(subsRes.record);
      if (advancePage && submissions.length > prevCount) currentPage += 1;
      if (!subsRes.ok) errorMessage = "Could not load older submissions from AtCoder Problems.";
    } catch (err) {
      if (err?.name === "AbortError") return;
      errorMessage = "Failed to load older submissions from AtCoder Problems.";
    } finally {
      if (activeController === controller) {
        isLoading = false;
        paint();
      }
    }
  }

  function setActive(active, { updateHash = true } = {}) {
    if (isActive === active) return;
    isActive = active;
    toggleProfileSiblings(active);
    panelHost.style.display = active ? "" : "none";

    if (active) {
      profileTab?.classList.remove("active");
      tabLi.classList.add("active");
      if (updateHash && win?.history?.replaceState && win.location.hash !== SUBMISSIONS_HASH) {
        win.history.replaceState(
          null,
          "",
          `${win.location.pathname}${win.location.search}${SUBMISSIONS_HASH}`
        );
      }
      syncFromCache();
      paint();
      if (!hasLoadedOnce) {
        hasLoadedOnce = true;
        loadData();
      }
    } else {
      tabLi.classList.remove("active");
      profileTab?.classList.add("active");
      if (updateHash && win?.history?.replaceState && win.location.hash === SUBMISSIONS_HASH) {
        win.history.replaceState(null, "", `${win.location.pathname}${win.location.search}`);
      }
      onProfileTabActivated?.();
    }
  }

  tabLink.addEventListener("click", (e) => {
    e.preventDefault();
    setActive(true);
  });
  profileTab?.querySelector("a")?.addEventListener("click", (e) => {
    if (!isActive) return;
    e.preventDefault();
    setActive(false);
  });
  win?.addEventListener?.("hashchange", () => {
    setActive(win.location.hash === SUBMISSIONS_HASH, { updateHash: false });
  });

  const unsubscribe = problemsClient.subscribeUser?.(username, () => {
    if (!isActive) return;
    syncFromCache();
    paint();
  });

  if (win?.location?.hash === SUBMISSIONS_HASH) setActive(true, { updateHash: false });

  return {
    tabLi,
    tabLink,
    panelHost,
    setActive,
    reload: () => loadData({ forceRefresh: true }),
    destroy() {
      activeController?.abort();
      unsubscribe?.();
    },
  };
}
