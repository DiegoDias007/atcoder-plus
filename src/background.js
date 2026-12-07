const ALLOWED_API_PREFIXES = [
  "https://kenkoooo.com/atcoder/atcoder-api/v3/",
  "https://kenkoooo.com/atcoder/resources/problem-models.json",
  "https://kenkoooo.com/atcoder/resources/problems.json",
];

const FETCH_TIMEOUT_MS = 20_000;
const inFlightControllers = new Map();

function isAllowedApiUrl(url) {
  return typeof url === "string" && ALLOWED_API_PREFIXES.some((prefix) => url.startsWith(prefix));
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "au_abort_fetch") {
    const requestId = message.requestId;
    if (typeof requestId === "string") {
      const controller = inFlightControllers.get(requestId);
      if (controller) {
        inFlightControllers.delete(requestId);
        controller.abort();
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type !== "au_fetch_json") {
    return false;
  }

  if (!isAllowedApiUrl(message.url)) {
    sendResponse({ ok: false, status: 400, error: "Disallowed URL" });
    return false;
  }

  const requestId = typeof message.requestId === "string" ? message.requestId : null;
  const controller = new AbortController();
  let timedOut = false;

  if (requestId) {
    inFlightControllers.set(requestId, controller);
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, FETCH_TIMEOUT_MS);

  (async () => {
    try {
      const resp = await fetch(message.url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      const retryAfter = resp.headers.get("Retry-After");
      if (!resp.ok) {
        sendResponse({ ok: false, status: resp.status, retryAfter, data: null });
        return;
      }
      const data = await resp.json();
      sendResponse({ ok: true, status: resp.status, retryAfter, data });
    } catch (err) {
      const isAbort = err?.name === "AbortError";
      sendResponse({
        ok: false,
        status: timedOut ? 408 : 0,
        aborted: isAbort && !timedOut,
        retryAfter: null,
        data: null,
        error: timedOut ? "Request timed out" : err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timeoutId);
      if (requestId && inFlightControllers.get(requestId) === controller) {
        inFlightControllers.delete(requestId);
      }
    }
  })();

  return true;
});
