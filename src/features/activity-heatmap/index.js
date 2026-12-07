import {
  LAST_YEAR_SELECTION,
  buildHeatmapGrid,
  computeActivityStats,
  getWindowBounds,
} from "./aggregate.js";
import { createActivityHeatmapView } from "./renderer.js";

export function resolveProfileUsername(doc, urlHandle) {
  const container = doc?.getElementById?.("main-container") || doc?.body || doc;
  const targetLower = typeof urlHandle === "string" ? urlHandle.trim().toLowerCase() : "";
  if (container?.querySelectorAll) {
    for (const link of container.querySelectorAll('a.username[href^="/users/"]')) {
      const text = (link.textContent || "").trim();
      if (text && (!targetLower || text.toLowerCase() === targetLower)) return text;
    }
  }
  return typeof urlHandle === "string" ? urlHandle.trim() : "";
}

export function findProfileMountTarget(doc = document) {
  const container = doc?.getElementById?.("main-container") || doc;
  if (!container?.querySelector) return null;
  const existing = container.querySelector(".au-profile-full-width");
  if (existing) return existing;
  const row =
    container.querySelector(".col-md-9")?.closest?.(".row") || container.querySelector(".row");
  if (!row) return container.querySelector(".col-md-9");
  const col = doc.createElement("div");
  col.className = "col-sm-12 au-profile-full-width";
  row.appendChild(col);
  return col;
}

export function mountActivityHeatmapFeature({
  urlHandle,
  problemsClient,
  doc = document,
  nowImpl = () => new Date(),
} = {}) {
  const mountTarget = findProfileMountTarget(doc);
  if (!mountTarget || mountTarget.querySelector?.(".au-activity-section")) return null;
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
      loadForSelection(selection);
    },
    onRefresh: () => loadForSelection(currentSelection, { forceRefresh: true }),
  });
  mountTarget.appendChild(view.root);

  function paint({ loading = false, error = null } = {}) {
    const nowDate = nowImpl();
    const daily = latestRecord?.dailyProblems || {};
    const hasData = Boolean(
      latestRecord &&
        (latestRecord.savedAt > 0 ||
          latestRecord.allTimeSolved != null ||
          latestRecord.coveredRanges?.length > 0)
    );
    view.render({
      grid: buildHeatmapGrid(daily, currentSelection, nowDate),
      stats: computeActivityStats(daily, {
        allTimeSolved: latestRecord?.allTimeSolved ?? null,
        selection: currentSelection,
        nowDate,
      }),
      selection: currentSelection,
      loading,
      error,
      hasData,
    });
  }

  async function loadForSelection(selection, { forceRefresh = false } = {}) {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const { fetchStartSec, fetchEndSec } = getWindowBounds(selection, nowImpl());

    isLoading = false;
    paint();
    try {
      const res = await problemsClient.ensureRangeLoaded(username, {
        startSec: fetchStartSec,
        endSec: fetchEndSec,
        includeAllTime: true,
        forceRefresh,
        signal: controller.signal,
        onFetchStart: () => {
          if (activeController !== controller) return;
          isLoading = true;
          paint({ loading: true });
        },
        onProgress: (partial) => {
          if (activeController !== controller) return;
          latestRecord = partial;
          paint({ loading: true });
        },
      });
      if (activeController !== controller) return;
      isLoading = false;
      latestRecord = res.record;
      if (!res.fromCache || !res.ok) {
        paint({ error: res.ok ? null : "Could not load full activity from AtCoder Problems API." });
      }
    } catch (err) {
      if (err?.name === "AbortError" || activeController !== controller) return;
      isLoading = false;
      paint({ error: "Could not load activity from AtCoder Problems API." });
    }
  }

  const unsubscribe = problemsClient.subscribeUser?.(username, () => {
    const fresh = problemsClient.readCachedActivity(username);
    if (!fresh) return;
    latestRecord = fresh;
    if (!isLoading) paint();
  });

  loadForSelection(currentSelection);
  return {
    username,
    destroy() {
      activeController?.abort();
      unsubscribe?.();
      view.destroy();
    },
  };
}
