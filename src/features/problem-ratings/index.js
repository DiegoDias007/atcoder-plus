import { findProfileMountTarget, resolveProfileUsername } from "../activity-heatmap/index.js";
import { buildProblemRatingsBuckets } from "./aggregate.js";
import { createProblemRatingsView } from "./renderer.js";

export function mountProblemRatingsFeature({
  urlHandle,
  problemsClient,
  doc = document,
  IntersectionObserverImpl = typeof IntersectionObserver !== "undefined"
    ? IntersectionObserver
    : null,
} = {}) {
  const mountTarget = findProfileMountTarget(doc);
  if (!mountTarget || mountTarget.querySelector?.(".au-ratings-section")) return null;
  const username = resolveProfileUsername(doc, urlHandle);
  if (!username) return null;

  let activeController = null;
  let observer = null;
  let isLoading = false;
  let triggeredLoad = false;
  let latestSolvedRecord = problemsClient.readCachedSolvedProblems(username);
  let latestModels = problemsClient.readCachedProblemModels();

  const view = createProblemRatingsView({
    onRefresh: () => {
      stopObserver();
      loadData({ forceRefresh: true });
    },
  });

  const activitySection = mountTarget.querySelector?.(".au-activity-section");
  if (activitySection?.parentNode) {
    activitySection.parentNode.insertBefore(view.root, activitySection.nextSibling);
  } else {
    mountTarget.appendChild(view.root);
  }

  function stopObserver() {
    observer?.disconnect();
    observer = null;
  }

  function paint({ loading = false, error = null, deferred = false } = {}) {
    const hasData = Boolean(latestSolvedRecord?.complete && latestModels != null);
    const { buckets, maxCount } = hasData
      ? buildProblemRatingsBuckets(latestSolvedRecord.problemIds, latestModels.difficulties)
      : { buckets: [], maxCount: 0 };
    view.render({ buckets, maxCount, loading, error, hasData, deferred });
  }

  async function loadData({ forceRefresh = false } = {}) {
    triggeredLoad = true;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;

    const hasCompleteCache = Boolean(latestSolvedRecord?.complete && latestModels != null);
    isLoading = !hasCompleteCache;
    paint({ loading: isLoading });

    const markFetching = () => {
      if (activeController !== controller || isLoading) return;
      isLoading = true;
      paint({ loading: true });
    };

    try {
      const [modelsResult, solvedResult] = await Promise.all([
        problemsClient.ensureProblemModelsLoaded({ forceRefresh, signal: controller.signal }),
        problemsClient.ensureAllTimeSolvedProblemsLoaded(username, {
          forceRefresh,
          signal: controller.signal,
          onFetchStart: markFetching,
        }),
      ]);
      if (activeController !== controller) return;
      if (modelsResult?.difficulties)
        latestModels = { savedAt: Date.now(), difficulties: modelsResult.difficulties };
      if (solvedResult?.record) latestSolvedRecord = solvedResult.record;
      isLoading = false;
      paint({
        error:
          modelsResult?.ok && solvedResult?.ok
            ? null
            : "Could not load full problem ratings from AtCoder Problems API.",
      });
    } catch (err) {
      if (err?.name === "AbortError" || activeController !== controller) return;
      isLoading = false;
      paint({ error: "Could not load problem ratings from AtCoder Problems API." });
    }
  }

  const unsubscribe = problemsClient.subscribeUser?.(username, () => {
    const fresh = problemsClient.readCachedSolvedProblems(username);
    if (!fresh) return;
    latestSolvedRecord = fresh;
    if (!isLoading)
      paint({ deferred: !triggeredLoad && !(latestSolvedRecord?.complete && latestModels) });
  });

  const hasCompleteCache = Boolean(latestSolvedRecord?.complete && latestModels != null);
  if (IntersectionObserverImpl) {
    paint({ deferred: !hasCompleteCache });
    observer = new IntersectionObserverImpl(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        stopObserver();
        loadData();
      },
      { rootMargin: "300px 0px" }
    );
    observer.observe(view.root);
  } else {
    loadData();
  }

  return {
    username,
    destroy() {
      stopObserver();
      activeController?.abort();
      unsubscribe?.();
      view.destroy();
    },
  };
}
