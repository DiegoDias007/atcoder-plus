import { createAtCoderClient } from "./atcoder/client.js";
import { createProblemsClient } from "./atcoder/problems-client.js";
import {
  createNativeStyleHarvester,
  createStandingsObserver,
  getStandingsTable,
} from "./atcoder/standings-dom.js";
import { createPageContext, detectPageReload } from "./bridge/page-context.js";
import { mountActivityHeatmapFeature } from "./features/activity-heatmap/index.js";
import { syncSolvedColumn } from "./features/solved-column/index.js";
import { mountTasksStatusFeature } from "./features/tasks-status/index.js";
import {
  createUpsolveStandingsFeature,
  startDocumentStartPrefetch,
} from "./features/upsolve-standings/index.js";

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
  const match = pathname.match(/^\/users\/([^/?#]+)\/?$/);
  if (!match) return null;
  try {
    return {
      urlHandle: decodeURIComponent(match[1]),
    };
  } catch (_) {
    return {
      urlHandle: match[1],
    };
  }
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

  pageContext.onChange(() => {
    upsolveFeature.maybeStartLoad({ tbody: null, taskScreenNames });
    observer.schedule();
  });
  upsolveFeature.maybeStartLoad({ tbody: null, taskScreenNames });
  observer.schedule();
}

function boot() {
  const standingsRoute = matchStandingsRoute(window.location.pathname);
  if (standingsRoute) {
    const client = createAtCoderClient();
    startDocumentStartPrefetch({
      contestId: standingsRoute.contestId,
      isVirtualStandings: standingsRoute.isVirtualStandings,
      client,
      isPageReload: detectPageReload(),
    });
    onDomReady(() => mountStandingsFeatures({ ...standingsRoute, client }));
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
    onDomReady(() => {
      const problemsClient = createProblemsClient();
      mountActivityHeatmapFeature({
        urlHandle: profileRoute.urlHandle,
        problemsClient,
      });
    });
  }
}

boot();
