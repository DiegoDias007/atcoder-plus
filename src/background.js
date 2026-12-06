const ALLOWED_API_PREFIX = "https://kenkoooo.com/atcoder/atcoder-api/v3/";

function isAllowedApiUrl(url) {
  return typeof url === "string" && url.startsWith(ALLOWED_API_PREFIX);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "au_fetch_json") {
    return false;
  }

  if (!isAllowedApiUrl(message.url)) {
    sendResponse({ ok: false, status: 400, error: "Disallowed URL" });
    return false;
  }

  (async () => {
    try {
      const resp = await fetch(message.url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const retryAfter = resp.headers.get("Retry-After");
      if (!resp.ok) {
        sendResponse({ ok: false, status: resp.status, retryAfter, data: null });
        return;
      }
      const data = await resp.json();
      sendResponse({ ok: true, status: resp.status, retryAfter, data });
    } catch (err) {
      sendResponse({
        ok: false,
        status: 0,
        retryAfter: null,
        data: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true;
});
