import { createProblemsClient } from "../atcoder/problems-client.js";
import {
  findProfileMountTarget,
  mountActivityHeatmapFeature,
  resolveProfileUsername,
} from "../features/activity-heatmap/index.js";
import { mountProblemRatingsFeature } from "../features/problem-ratings/index.js";
import { mountUserSubmissionsFeature } from "../features/user-submissions/index.js";

async function boot() {
  const match = window.location.pathname.match(/^\/users\/([^/?#]+)(\/history)?\/?$/);
  if (!match) return;
  let urlHandle = match[1];
  try {
    urlHandle = decodeURIComponent(match[1]);
  } catch {}

  if (match[2]) {
    mountUserSubmissionsFeature({ urlHandle, isHistoryPage: true });
    return;
  }

  const problemsClient = createProblemsClient();
  const canonicalUsername = resolveProfileUsername(document, urlHandle);
  const landingOnSubmissions = window.location.hash === "#submissions";
  await problemsClient.preload(canonicalUsername, {
    includeModels: !landingOnSubmissions,
    includeTitles: landingOnSubmissions,
  });

  let profileWidgetsMounted = false;
  function mountProfileWidgets() {
    if (profileWidgetsMounted) return;
    profileWidgetsMounted = true;
    mountActivityHeatmapFeature({ urlHandle, problemsClient });
    mountProblemRatingsFeature({ urlHandle, problemsClient });
  }

  findProfileMountTarget(document);
  if (landingOnSubmissions) {
    mountUserSubmissionsFeature({
      urlHandle,
      problemsClient,
      onProfileTabActivated: mountProfileWidgets,
    });
  } else {
    mountProfileWidgets();
    mountUserSubmissionsFeature({ urlHandle, problemsClient });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
