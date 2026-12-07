import {
  LAST_YEAR_SELECTION,
  buildHeatmapGrid,
  computeActivityStats,
  getWindowBounds,
} from "./aggregate.js";
import { createActivityHeatmapView } from "./renderer.js";

/**
 * Extract the canonical username casing from the profile DOM (falling back to URL handle)
 * because AtCoder Problems API lookups can be case-sensitive.
 */
export function resolveProfileUsername(doc, urlHandle) {
  const container = doc?.getElementById?.("main-container") || doc?.body || doc;
  const targetLower = typeof urlHandle === "string" ? urlHandle.trim().toLowerCase() : "";

  if (container?.querySelectorAll) {
    const links = container.querySelectorAll('a.username[href^="/users/"]');
    for (const link of links) {
      const text = (link.textContent || "").trim();
      if (text && (!targetLower || text.toLowerCase() === targetLower)) {
        return text;
      }
    }
  }

  return typeof urlHandle === "string" ? urlHandle.trim() : "";
}

/**
 * Find or create a full-width column (`.col-sm-12.au-profile-full-width`) inside
 * the main profile `.row` so profile widgets span the full container width below
 * the `.col-md-3` / `.col-md-9` columns.
 */
export function findProfileMountTarget(doc = document) {
  const container = doc?.getElementById?.("main-container") || doc;
  if (!container?.querySelector) return null;

  const existing = container.querySelector(".au-profile-full-width");
  if (existing) return existing;

  const profileRow =
    container.querySelector(".col-md-9")?.closest?.(".row") || container.querySelector(".row");
  if (!profileRow) return container.querySelector(".col-md-9");

  const fullWidthCol = doc.createElement("div");
  fullWidthCol.className = "col-sm-12 au-profile-full-width";
  profileRow.appendChild(fullWidthCol);
  return fullWidthCol;
}

/**
 * Mount the Codeforces-style user activity heatmap on `/users/<handle>`.
 */
export function mountActivityHeatmapFeature({
  urlHandle,
  problemsClient,
  doc = document,
  nowImpl = () => new Date(),
} = {}) {
  const mountTarget = findProfileMountTarget(doc);
  if (!mountTarget) return null;

  // Guard against duplicate mounts
  if (mountTarget.querySelector?.(".au-activity-section")) return null;

  const username = resolveProfileUsername(doc, urlHandle);
  if (!username) return null;

  let currentSelection = LAST_YEAR_SELECTION;
  let activeController = null;
  let isLoading = false;
  let latestRecord = problemsClient.readCachedActivity(username);

  const view = createActivityHeatmapView({
    nowDate: nowImpl(),
    onYearChange: (selection) => {
      currentSelection = selection;
      loadForSelection(selection, { forceRefresh: false });
    },
    onRefresh: () => {
      loadForSelection(currentSelection, { forceRefresh: true });
    },
  });

  mountTarget.appendChild(view.root);

  function paint({ loading = false, error = null } = {}) {
    const nowDate = nowImpl();
    const dailyProblems = latestRecord?.dailyProblems || {};
    const grid = buildHeatmapGrid(dailyProblems, currentSelection, nowDate);
    const stats = computeActivityStats(dailyProblems, {
      allTimeSolved: latestRecord?.allTimeSolved ?? null,
      selection: currentSelection,
      nowDate,
    });

    const hasData =
      latestRecord != null &&
      (latestRecord.savedAt > 0 ||
        latestRecord.allTimeSolved != null ||
        (latestRecord.coveredRanges && latestRecord.coveredRanges.length > 0));

    view.render({
      grid,
      stats,
      selection: currentSelection,
      loading,
      error,
      hasData,
    });
  }

  async function loadForSelection(selection, { forceRefresh = false } = {}) {
    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    const nowDate = nowImpl();
    const { fetchStartSec, fetchEndSec } = getWindowBounds(selection, nowDate);

    // Paint cached data immediately (SWR) without flickering a spinner on cache hits
    isLoading = false;
    paint({ loading: false, error: null });

    try {
      const result = await problemsClient.ensureRangeLoaded(username, {
        startSec: fetchStartSec,
        endSec: fetchEndSec,
        includeAllTime: true,
        forceRefresh,
        signal: controller.signal,
        onFetchStart: () => {
          if (activeController !== controller) return;
          isLoading = true;
          paint({ loading: true, error: null });
        },
        onProgress: (partialRecord) => {
          if (activeController !== controller) return;
          latestRecord = partialRecord;
          paint({ loading: true, error: null });
        },
      });

      if (activeController !== controller) return;
      isLoading = false;
      latestRecord = result.record;
      if (!result.fromCache || !result.ok) {
        paint({
          loading: false,
          error: result.ok ? null : "Could not load full activity from AtCoder Problems API.",
        });
      }
    } catch (err) {
      if (err?.name === "AbortError" || activeController !== controller) {
        return;
      }
      isLoading = false;
      paint({
        loading: false,
        error: "Could not load activity from AtCoder Problems API.",
      });
    }
  }

  const unsubscribe = problemsClient.subscribeUser?.(username, () => {
    const fresh = problemsClient.readCachedActivity(username);
    if (!fresh) return;
    latestRecord = fresh;
    if (!isLoading) {
      paint({ loading: false, error: null });
    }
  });

  loadForSelection(currentSelection, { forceRefresh: false });

  return {
    username,
    destroy: () => {
      activeController?.abort();
      unsubscribe?.();
      view.destroy();
    },
  };
}
