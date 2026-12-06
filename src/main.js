import { createAtCoderClient } from "./atcoder/client.js";
import {
  createNativeStyleHarvester,
  createStandingsObserver,
  getStandingsTable,
} from "./atcoder/standings-dom.js";
import { createPageContext } from "./bridge/page-context.js";
import { syncSolvedColumn } from "./features/solved-column/index.js";
import { mountTasksStatusFeature } from "./features/tasks-status/index.js";
import { createUpsolveStandingsFeature } from "./features/upsolve-standings/index.js";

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

function mountStandingsFeatures({ contestId, isVirtualStandings }) {
  const pageContext = createPageContext(contestId);
  const client = createAtCoderClient();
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
    mountStandingsFeatures(standingsRoute);
    return;
  }

  const tasksRoute = matchTasksRoute(window.location.pathname);
  if (tasksRoute) {
    const client = createAtCoderClient();
    mountTasksStatusFeature({ contestId: tasksRoute.contestId, client });
  }
}

boot();
