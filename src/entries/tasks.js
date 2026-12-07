import { createAtCoderClient } from "../atcoder/client.js";
import { mountTasksStatusFeature } from "../features/tasks-status/index.js";

function boot() {
  const match = window.location.pathname.match(/^\/contests\/([^/]+)\/tasks\/?$/);
  if (!match) return;
  mountTasksStatusFeature({ contestId: match[1], client: createAtCoderClient() });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
