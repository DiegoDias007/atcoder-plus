import { findProfileMountTarget, resolveProfileUsername } from "../activity-heatmap/index.js";
import { buildProblemRatingsBuckets } from "./aggregate.js";
import { createProblemRatingsView } from "./renderer.js";

/**
 * Mount the Problem Ratings bar chart on `/users/<handle>`, right below the activity heatmap.
 */
export function mountProblemRatingsFeature({ urlHandle, problemsClient, doc = document } = {}) {
  const mountTarget = findProfileMountTarget(doc);
  if (!mountTarget) return null;

  // Guard against duplicate mounts
  if (mountTarget.querySelector?.(".au-ratings-section")) return null;

  const username = resolveProfileUsername(doc, urlHandle);
  if (!username) return null;

  let activeController = null;
  let isLoading = false;
  let latestSolvedRecord = problemsClient.readCachedSolvedProblems(username);
  let latestModels = problemsClient.readCachedProblemModels();

  const view = createProblemRatingsView({
    onRefresh: () => {
      loadData({ forceRefresh: true });
    },
  });

  const activitySection = mountTarget.querySelector?.(".au-activity-section");
  if (activitySection?.parentNode) {
    activitySection.parentNode.insertBefore(view.root, activitySection.nextSibling);
  } else {
    mountTarget.appendChild(view.root);
  }

  function paint({ loading = false, error = null } = {}) {
    const hasCompleteData = Boolean(latestSolvedRecord?.complete && latestModels != null);
    const problemIds = hasCompleteData ? latestSolvedRecord.problemIds : [];
    const difficulties = hasCompleteData ? latestModels.difficulties : {};
    const { buckets, maxCount } = buildProblemRatingsBuckets(problemIds, difficulties);

    view.render({
      buckets,
      maxCount,
      loading,
      error,
      hasData: hasCompleteData,
    });
  }

  async function loadData({ forceRefresh = false } = {}) {
    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    const hasCompleteCache = Boolean(latestSolvedRecord?.complete && latestModels != null);

    // Paint cached data immediately only if we already have a complete snapshot;
    // otherwise wait until all submissions and problem models finish loading.
    isLoading = !hasCompleteCache;
    paint({ loading: isLoading, error: null });

    const markFetching = () => {
      if (activeController !== controller || isLoading) return;
      isLoading = true;
      paint({ loading: true, error: null });
    };

    try {
      const modelsPromise = problemsClient.ensureProblemModelsLoaded({
        forceRefresh,
        signal: controller.signal,
      });

      const solvedPromise = problemsClient.ensureAllTimeSolvedProblemsLoaded(username, {
        forceRefresh,
        signal: controller.signal,
        onFetchStart: markFetching,
      });

      const [modelsResult, solvedResult] = await Promise.all([modelsPromise, solvedPromise]);
      if (activeController !== controller) return;

      if (modelsResult?.difficulties) {
        latestModels = { savedAt: Date.now(), difficulties: modelsResult.difficulties };
      }
      if (solvedResult?.record) {
        latestSolvedRecord = solvedResult.record;
      }

      isLoading = false;
      const ok = Boolean(modelsResult?.ok && solvedResult?.ok);
      paint({
        loading: false,
        error: ok ? null : "Could not load full problem ratings from AtCoder Problems API.",
      });
    } catch (err) {
      if (err?.name === "AbortError" || activeController !== controller) {
        return;
      }
      isLoading = false;
      paint({
        loading: false,
        error: "Could not load problem ratings from AtCoder Problems API.",
      });
    }
  }

  const unsubscribe = problemsClient.subscribeUser?.(username, () => {
    const fresh = problemsClient.readCachedSolvedProblems(username);
    if (!fresh) return;
    latestSolvedRecord = fresh;
    if (!isLoading) {
      paint({ loading: false, error: null });
    }
  });

  loadData({ forceRefresh: false });

  return {
    username,
    destroy: () => {
      activeController?.abort();
      unsubscribe?.();
      view.destroy();
    },
  };
}
