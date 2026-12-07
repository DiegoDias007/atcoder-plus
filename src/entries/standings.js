import { createAtCoderClient } from "../atcoder/client.js";
import {
  createNativeStyleHarvester,
  createStandingsObserver,
  getStandingsTable,
} from "../atcoder/standings-dom.js";
import { createPageContext } from "../bridge/page-context.js";
import { syncSolvedColumn } from "../features/solved-column/index.js";
import { createUpsolveStandingsFeature } from "../features/upsolve-standings/index.js";

function boot() {
  const match = window.location.pathname.match(/^\/contests\/([^/]+)\/standings(\/([^/?#]+))?/);
  if (!match) return;

  const contestId = match[1];
  const isVirtualStandings = match[3] === "virtual";
  const client = createAtCoderClient();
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
      if (colInfo.tasks.length > 0) taskScreenNames = colInfo.tasks;
      harvester.harvest(tbody, pageContext.get().userScreenName);
      upsolveFeature.render({ tbody, totalCols: colInfo.totalCols, taskScreenNames });
    });
    upsolveFeature.maybeStartLoad({ tbody, taskScreenNames });
  }

  pageContext.onChange(() => observer.schedule());
  observer.schedule();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
