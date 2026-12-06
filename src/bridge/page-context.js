const BRIDGE_SOURCE = "atcoder-upsolve-bridge";
const CONTENT_SOURCE = "atcoder-upsolve-content";

export function detectPageReload() {
  try {
    const navEntries = performance.getEntriesByType?.("navigation");
    if (navEntries && navEntries.length > 0) {
      return navEntries[0].type === "reload";
    }
    return performance.navigation?.type === 1;
  } catch (_) {
    return false;
  }
}

/**
 * Manages communication with the MAIN-world page bridge and tracks
 * reload state and context readiness behind a small subscription interface.
 */
export function createPageContext(contestId, { readyTimeoutMs = 400 } = {}) {
  let context = {
    contestScreenName: contestId || null,
    userScreenName: null,
    startTimeMs: null,
    endTimeMs: null,
    favorites: [],
    vueFavOnly: null,
    storedFavOnly: null,
  };
  let contextReceived = false;
  let contextWaitExpired = false;
  const pageReload = detectPageReload();
  const listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      listener(context);
    }
  }

  function requestRefresh() {
    window.postMessage({ source: CONTENT_SOURCE, type: "REQUEST_CONTEXT" }, window.location.origin);
  }

  function handleMessage(event) {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== BRIDGE_SOURCE || data.type !== "CONTEXT") return;

    const payload = data.payload || {};
    contextReceived = true;
    context = {
      ...context,
      ...payload,
      contestScreenName: payload.contestScreenName || contestId || null,
    };
    notify();
  }

  window.addEventListener("message", handleMessage);

  // Fallback timer in case the MAIN-world bridge is delayed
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
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      clearTimeout(readyTimer);
      window.removeEventListener("message", handleMessage);
      listeners.clear();
    },
  };
}
