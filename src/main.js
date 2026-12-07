import { createAtCoderClient } from "./atcoder/client.js";
import { createProblemsClient } from "./atcoder/problems-client.js";
import {
  createNativeStyleHarvester,
  createStandingsObserver,
  getStandingsTable,
} from "./atcoder/standings-dom.js";
import { createPageContext } from "./bridge/page-context.js";
import {
  findProfileMountTarget,
  mountActivityHeatmapFeature,
  resolveProfileUsername,
} from "./features/activity-heatmap/index.js";
import { mountProblemRatingsFeature } from "./features/problem-ratings/index.js";
import { syncSolvedColumn } from "./features/solved-column/index.js";
import { mountTasksStatusFeature } from "./features/tasks-status/index.js";
import { createUpsolveStandingsFeature } from "./features/upsolve-standings/index.js";
import { mountUserSubmissionsFeature } from "./features/user-submissions/index.js";

function matchStandingsRoute(pathname) {
  const match = pathname.match(/^\/contests\/([^/]+)\/standings(\/([^/?#]+))?/);
  if (!match) return null;
  return {
    contestId: match[1],
    isVirtualStandings: match[3] === "virtual",
  };
}

function matchTasksRoute(pathname) {
  const match = pathname.match(/^\/contests\/([^/]+)\/tasks\/?$/);
  if (!match) return null;
  return {
    contestId: match[1],
  };
}

function matchUserProfileRoute(pathname) {
  const match = pathname.match(/^\/users\/([^/?#]+)(\/history)?\/?$/);
  if (!match) return null;
  let urlHandle = match[1];
  try {
    urlHandle = decodeURIComponent(match[1]);
  } catch (_) {
    // Keep raw handle
  }
  return {
    urlHandle,
    isHistoryPage: Boolean(match[2]),
  };
}

function onDomReady(fn) {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", fn, { once: true });
  } else {
    fn();
  }
}

function mountStandingsFeatures({ contestId, isVirtualStandings, client }) {
  const pageContext = createPageContext(contestId);
  const harvester = createNativeStyleHarvester();
  let taskScreenNames = [];

  const observer = createStandingsObserver({
    onDomMutation: () => pageContext.requestRefresh(),
    onRender: renderAndMaybeLoad,
  });

  const upsolveFeature = createUpsolveStandingsFeature({
    contestId,
    isVirtualStandings,
    pageContext,
    client,
    harvester,
    scheduleRender: () => observer.schedule(),
  });

  function renderAndMaybeLoad() {
    const found = getStandingsTable();
    if (!found) return;
    const { table, tbody } = found;

    observer.runMutating(() => {
      const colInfo = syncSolvedColumn(table, tbody);
      if (!colInfo) return;

      if (colInfo.tasks.length > 0) {
        taskScreenNames = colInfo.tasks;
      }

      harvester.harvest(tbody, pageContext.get().userScreenName);
      upsolveFeature.render({
        tbody,
        totalCols: colInfo.totalCols,
        taskScreenNames,
      });
    });

    upsolveFeature.maybeStartLoad({ tbody, taskScreenNames });
  }

  pageContext.onChange(() => observer.schedule());
  observer.schedule();
}

function boot() {
  const standingsRoute = matchStandingsRoute(window.location.pathname);
  if (standingsRoute) {
    onDomReady(() => {
      const client = createAtCoderClient();
      mountStandingsFeatures({ ...standingsRoute, client });
    });
    return;
  }

  const tasksRoute = matchTasksRoute(window.location.pathname);
  if (tasksRoute) {
    onDomReady(() => {
      const client = createAtCoderClient();
      mountTasksStatusFeature({ contestId: tasksRoute.contestId, client });
    });
    return;
  }

  const profileRoute = matchUserProfileRoute(window.location.pathname);
  if (profileRoute) {
    onDomReady(async () => {
      const problemsClient = createProblemsClient();
      const canonicalUsername = resolveProfileUsername(document, profileRoute.urlHandle);
      await problemsClient.preload(canonicalUsername);

      if (profileRoute.isHistoryPage) {
        mountUserSubmissionsFeature({
          urlHandle: profileRoute.urlHandle,
          isHistoryPage: true,
          problemsClient,
        });
        return;
      }

      // Ensure the full-width profile container exists before mounting tabs so
      // activating `#submissions` on initial load hides it cleanly alongside native columns.
      findProfileMountTarget(document);

      const landingOnSubmissions = window.location.hash === "#submissions";
      if (landingOnSubmissions) {
        mountUserSubmissionsFeature({
          urlHandle: profileRoute.urlHandle,
          isHistoryPage: false,
          problemsClient,
        });
      }

      mountActivityHeatmapFeature({
        urlHandle: profileRoute.urlHandle,
        problemsClient,
      });
      mountProblemRatingsFeature({
        urlHandle: profileRoute.urlHandle,
        problemsClient,
      });

      if (!landingOnSubmissions) {
        mountUserSubmissionsFeature({
          urlHandle: profileRoute.urlHandle,
          isHistoryPage: false,
          problemsClient,
        });
      }
    });
  }
}

boot();
