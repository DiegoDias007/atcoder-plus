import { resolveProfileUsername } from "../activity-heatmap/index.js";
import { DEFAULT_PAGE_SIZE, paginateSubmissions, sortSubmissions } from "./filter.js";
import { createUserSubmissionsView } from "./renderer.js";

const SUBMISSIONS_HASH = "#submissions";

/**
 * Locate the user profile navigation tabs (`ul#user-nav-tabs`).
 */
export function findUserNavTabs(doc = document) {
  return doc?.getElementById?.("user-nav-tabs") || doc?.querySelector?.("ul.nav-tabs") || null;
}

/**
 * Find the Competition History tab `<li>` inside `navTabs` so we can insert right after it.
 */
function findHistoryTabItem(navTabs) {
  if (!navTabs?.querySelectorAll) return null;
  const links = navTabs.querySelectorAll("li > a[href]");
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    if (/\/users\/[^/]+\/history/.test(href)) {
      return link.parentElement;
    }
  }
  return null;
}

/**
 * Find the Profile tab `<li>` inside `navTabs`.
 */
function findProfileTabItem(navTabs) {
  if (!navTabs?.querySelectorAll) return null;
  const links = navTabs.querySelectorAll("li > a[href]");
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    if (/^\/users\/[^/?#]+\/?$/.test(href)) {
      return link.parentElement;
    }
  }
  return null;
}

/**
 * Mount the Submissions tab on `/users/<handle>` and `/users/<handle>/history`.
 * On `/users/<handle>/history`, only the nav tab is injected (linking to `/users/<handle>#submissions`).
 * On `/users/<handle>`, clicking the tab swaps the profile body to the Submissions table in-place.
 */
export function mountUserSubmissionsFeature({
  urlHandle,
  isHistoryPage = false,
  problemsClient,
  doc = document,
  win = typeof window !== "undefined" ? window : null,
} = {}) {
  const navTabs = findUserNavTabs(doc);
  if (!navTabs) return null;

  // Guard against duplicate mounts
  if (navTabs.querySelector?.(".au-submissions-tab")) return null;

  const username = resolveProfileUsername(doc, urlHandle);
  if (!username) return null;

  const tabLi = doc.createElement("li");
  tabLi.className = "au-submissions-tab";
  const tabLink = doc.createElement("a");
  tabLink.href = `/users/${encodeURIComponent(username)}${SUBMISSIONS_HASH}`;

  const icon = doc.createElement("span");
  icon.className = "glyphicon glyphicon-list";
  icon.setAttribute("aria-hidden", "true");
  tabLink.appendChild(icon);
  tabLink.appendChild(doc.createTextNode(" Submissions"));
  tabLi.appendChild(tabLink);

  const historyTab = findHistoryTabItem(navTabs);
  if (historyTab?.nextSibling) {
    navTabs.insertBefore(tabLi, historyTab.nextSibling);
  } else {
    navTabs.appendChild(tabLi);
  }

  // On `/users/<handle>/history`, clicking the link navigates to `/users/<handle>#submissions`.
  if (isHistoryPage) {
    return { tabLi, tabLink };
  }

  const mainContainer = doc.getElementById?.("main-container");
  if (!mainContainer) return { tabLi, tabLink };

  // Capture the direct column/wrapper holding the nav tabs inside the profile `.row`
  // so we can insert our full-width column right below the tabs and toggle all other
  // sibling columns (`.col-md-3`, `.col-md-9`, `.au-profile-full-width`, etc.).
  const navContainer = navTabs.parentElement;
  const profileTab = findProfileTabItem(navTabs);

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
      if (sort.sortBy === colKey) {
        sort = { sortBy: colKey, sortDir: sort.sortDir === "desc" ? "asc" : "desc" };
      } else {
        sort = { sortBy: colKey, sortDir: "desc" };
      }
      currentPage = 1;
      paint();
    },
    onPageChange: (nextPage) => {
      currentPage = nextPage;
      paint();
    },
    onLoadOlder: ({ advancePage = false } = {}) => {
      loadOlder({ advancePage });
    },
    onRefresh: () => {
      loadData({ forceRefresh: true });
    },
  });

  const panelHost = doc.createElement("div");
  panelHost.className = "col-sm-12 au-submissions-host";
  panelHost.style.display = "none";
  panelHost.appendChild(view.root);

  if (navContainer?.nextSibling && navContainer.parentElement) {
    navContainer.parentElement.insertBefore(panelHost, navContainer.nextSibling);
  } else if (navContainer?.parentElement) {
    navContainer.parentElement.appendChild(panelHost);
  } else {
    mainContainer.appendChild(panelHost);
  }

  function getProfileSiblings() {
    const parent = panelHost.parentElement;
    if (!parent) return [];
    const siblings = [];
    let el = navContainer ? navContainer.nextElementSibling : parent.firstElementChild;
    while (el) {
      if (el !== panelHost) {
        siblings.push(el);
      }
      el = el.nextElementSibling;
    }
    return siblings;
  }

  function syncFromCache() {
    const latest = problemsClient.readCachedUserSubmissions(username);
    if (latest) {
      submissions = latest.submissions || [];
      oldestLoadedSecond = latest.oldestLoadedSecond ?? oldestLoadedSecond;
    }
    const latestTitles = problemsClient.readCachedProblemTitles()?.titles;
    if (latestTitles) {
      problemTitles = latestTitles;
    }
  }

  function getSortedSubmissionsMemo() {
    const key = `${sort.sortBy}:${sort.sortDir}`;
    if (cachedSortRef === submissions && cachedSortKey === key) {
      return cachedSorted;
    }
    cachedSortRef = submissions;
    cachedSortKey = key;
    // `problemsClient` already returns submissions sorted by `epoch_second desc, id desc`
    cachedSorted =
      sort.sortBy === "epoch_second" && sort.sortDir === "desc"
        ? submissions
        : sortSubmissions(submissions, sort);
    return cachedSorted;
  }

  function paint() {
    const sorted = getSortedSubmissionsMemo();
    const pageResult = paginateSubmissions(sorted, currentPage, DEFAULT_PAGE_SIZE);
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

  async function loadData({ forceRefresh = false } = {}) {
    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;
    errorMessage = null;
    syncFromCache();
    paint();

    try {
      const titlesPromise = problemsClient
        .ensureProblemTitlesLoaded({ forceRefresh: false, signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          if (res?.titles) {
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
          submissions = record.submissions || [];
          oldestLoadedSecond = record.oldestLoadedSecond ?? oldestLoadedSecond;
          paint();
        },
      });

      if (controller.signal.aborted) return;
      submissions = subsRes.record?.submissions || submissions;
      oldestLoadedSecond = subsRes.record?.oldestLoadedSecond ?? oldestLoadedSecond;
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
    if (activeController) {
      activeController.abort();
    }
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
          submissions = record.submissions || [];
          oldestLoadedSecond = record.oldestLoadedSecond ?? oldestLoadedSecond;
          paint();
        },
      });

      if (controller.signal.aborted) return;
      submissions = subsRes.record?.submissions || submissions;
      oldestLoadedSecond = subsRes.record?.oldestLoadedSecond ?? oldestLoadedSecond;
      if (advancePage && submissions.length > prevCount) {
        currentPage += 1;
      }
      if (!subsRes.ok) {
        errorMessage = "Could not load older submissions from AtCoder Problems.";
      }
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

    const siblings = getProfileSiblings();
    for (const el of siblings) {
      el.style.display = active ? "none" : "";
    }
    panelHost.style.display = active ? "" : "none";

    if (active) {
      if (profileTab) profileTab.classList.remove("active");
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
        loadData({ forceRefresh: false });
      }
    } else {
      tabLi.classList.remove("active");
      if (profileTab) profileTab.classList.add("active");
      if (updateHash && win?.history?.replaceState && win.location.hash === SUBMISSIONS_HASH) {
        win.history.replaceState(null, "", `${win.location.pathname}${win.location.search}`);
      }
    }
  }

  tabLink.addEventListener("click", (e) => {
    e.preventDefault();
    setActive(true);
  });

  if (profileTab) {
    const profileLink = profileTab.querySelector("a");
    profileLink?.addEventListener("click", (e) => {
      if (isActive) {
        e.preventDefault();
        setActive(false);
      }
    });
  }

  win?.addEventListener?.("hashchange", () => {
    setActive(win.location.hash === SUBMISSIONS_HASH, { updateHash: false });
  });

  const unsubscribe = problemsClient.subscribeUser?.(username, () => {
    if (!isActive) return;
    syncFromCache();
    paint();
  });

  if (win?.location?.hash === SUBMISSIONS_HASH) {
    setActive(true, { updateHash: false });
  }

  return {
    tabLi,
    tabLink,
    panelHost,
    setActive,
    reload: () => loadData({ forceRefresh: true }),
    destroy: () => {
      activeController?.abort();
      unsubscribe?.();
    },
  };
}
