const BRIDGE_SOURCE = "atcoder-upsolve-bridge";
const CONTENT_SOURCE = "atcoder-upsolve-content";

function detectPageReload() {
  try {
    const nav = performance.getEntriesByType?.("navigation");
    return nav?.length > 0 ? nav[0].type === "reload" : performance.navigation?.type === 1;
  } catch {
    return false;
  }
}

function sameStringArray(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameContext(a, b) {
  return (
    a.contestScreenName === b.contestScreenName &&
    a.userScreenName === b.userScreenName &&
    a.startTimeMs === b.startTimeMs &&
    a.endTimeMs === b.endTimeMs &&
    a.vueFavOnly === b.vueFavOnly &&
    sameStringArray(a.favorites, b.favorites)
  );
}

export function createPageContext(contestId, { readyTimeoutMs = 400 } = {}) {
  let context = {
    contestScreenName: contestId || null,
    userScreenName: null,
    startTimeMs: null,
    endTimeMs: null,
    favorites: [],
    vueFavOnly: null,
  };
  let contextReceived = false;
  let contextWaitExpired = false;
  const pageReload = detectPageReload();
  const listeners = new Set();

  const notify = () => {
    for (const fn of listeners) fn(context);
  };
  const requestRefresh = () => {
    window.postMessage({ source: CONTENT_SOURCE, type: "REQUEST_CONTEXT" }, window.location.origin);
  };

  function isSameWindowSource(source) {
    return (
      source === window || (Boolean(window.wrappedJSObject) && source === window.wrappedJSObject)
    );
  }

  function handleMessage(event) {
    if (!isSameWindowSource(event.source) || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== BRIDGE_SOURCE || data.type !== "CONTEXT") return;
    const payload = data.payload || {};
    const next = {
      ...context,
      ...payload,
      contestScreenName: payload.contestScreenName || contestId || null,
    };
    const first = !contextReceived;
    contextReceived = true;
    if (!first && sameContext(context, next)) return;
    context = next;
    notify();
  }

  window.addEventListener("message", handleMessage);
  const readyTimer = setTimeout(() => {
    if (!contextReceived) {
      contextWaitExpired = true;
      notify();
    }
  }, readyTimeoutMs);
  requestRefresh();

  return {
    get: () => context,
    isReady: () => contextReceived || contextWaitExpired,
    isPageReload: () => pageReload,
    requestRefresh,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    destroy() {
      clearTimeout(readyTimer);
      window.removeEventListener("message", handleMessage);
      listeners.clear();
    },
  };
}
