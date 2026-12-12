const API_BASE = "https://kenkoooo.com/atcoder/atcoder-api/v3/";
const MODELS_URL = "https://kenkoooo.com/atcoder/resources/problem-models.json";
const PROBLEMS_URL = "https://kenkoooo.com/atcoder/resources/problems.json";
const ALLOWED_API_PREFIXES = [API_BASE, MODELS_URL, PROBLEMS_URL];

const FETCH_TIMEOUT_MS = 20_000;

function isAllowedApiUrl(url) {
  return typeof url === "string" && ALLOWED_API_PREFIXES.some((prefix) => url.startsWith(prefix));
}

export function projectKenkoooPayload(url, data) {
  if (url.startsWith(MODELS_URL) && data && typeof data === "object" && !Array.isArray(data)) {
    const out = {};
    for (const [id, model] of Object.entries(data)) {
      if (model && typeof model.difficulty === "number" && Number.isFinite(model.difficulty)) {
        out[id] = model.difficulty;
      }
    }
    return out;
  }

  if (url.startsWith(PROBLEMS_URL) && Array.isArray(data)) {
    const out = {};
    for (const item of data) {
      if (!item || typeof item.id !== "string" || !item.id) continue;
      const title =
        typeof item.title === "string" && item.title.trim()
          ? item.title.trim()
          : typeof item.name === "string" && item.name.trim()
            ? item.name.trim()
            : "";
      if (title) out[item.id] = title;
    }
    return out;
  }

  if (url.startsWith(`${API_BASE}user/submissions`) && Array.isArray(data)) {
    return data.map((s) =>
      Array.isArray(s)
        ? s
        : [
            s?.id ?? null,
            s?.epoch_second ?? null,
            s?.problem_id || "",
            s?.contest_id || "",
            s?.language || "",
            s?.point ?? 0,
            s?.length ?? 0,
            s?.result || "",
            s?.execution_time ?? null,
          ]
    );
  }

  return data;
}

export function createBackgroundHandler({ fetchImpl = (...args) => fetch(...args) } = {}) {
  const flights = new Map();
  const reqMap = new Map();
  const etags = new Map();

  function startFlight(flightKey, url, clientEtag) {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, FETCH_TIMEOUT_MS);

    const isStaticResource = url.startsWith(MODELS_URL) || url.startsWith(PROBLEMS_URL);
    const cached = isStaticResource ? etags.get(url) : null;
    const effectiveEtag = clientEtag || cached?.etag || null;
    const headers = { Accept: "application/json" };
    if (effectiveEtag) {
      headers["If-None-Match"] = effectiveEtag;
    }

    const promise = (async () => {
      try {
        const resp = await fetchImpl(url, { method: "GET", headers, signal: controller.signal });
        const retryAfter = resp.headers?.get?.("Retry-After") || null;
        const etag = resp.headers?.get?.("ETag") || effectiveEtag || null;

        if (resp.status === 304) {
          if (clientEtag) {
            return { ok: true, status: 304, notModified: true, etag, retryAfter, data: null };
          }
          if (cached) {
            return {
              ok: true,
              status: 200,
              notModified: false,
              etag,
              retryAfter,
              data: cached.data,
            };
          }
        }

        if (!resp.ok) {
          return { ok: false, status: resp.status, retryAfter, etag: null, data: null };
        }

        const projected = projectKenkoooPayload(url, await resp.json());
        if (isStaticResource && etag) {
          etags.set(url, { etag, data: projected });
        }
        return {
          ok: true,
          status: resp.status,
          notModified: false,
          etag,
          retryAfter,
          data: projected,
        };
      } catch (err) {
        const isAbort = err?.name === "AbortError";
        return {
          ok: false,
          status: timedOut ? 408 : 0,
          aborted: isAbort && !timedOut,
          retryAfter: null,
          etag: null,
          data: null,
          error: timedOut ? "Request timed out" : err instanceof Error ? err.message : String(err),
        };
      } finally {
        clearTimeout(timeoutId);
        if (flights.get(flightKey)?.controller === controller) {
          flights.delete(flightKey);
        }
      }
    })();

    const entry = { controller, subscribers: new Set(), promise };
    flights.set(flightKey, entry);
    return entry;
  }

  return function handleMessage(message, _sender, sendResponse) {
    if (!message || typeof message.type !== "string") return false;

    if (message.type === "au_abort_fetch") {
      const requestId = message.requestId;
      if (typeof requestId === "string") {
        const flightKey = reqMap.get(requestId);
        reqMap.delete(requestId);
        if (flightKey) {
          const entry = flights.get(flightKey);
          if (entry) {
            entry.subscribers.delete(requestId);
            if (entry.subscribers.size === 0) {
              flights.delete(flightKey);
              entry.controller.abort();
            }
          }
        }
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type !== "au_fetch_json") return false;

    if (!isAllowedApiUrl(message.url)) {
      sendResponse({ ok: false, status: 400, error: "Disallowed URL" });
      return false;
    }

    const requestId = typeof message.requestId === "string" ? message.requestId : null;
    const clientEtag =
      typeof message.ifNoneMatch === "string" && message.ifNoneMatch ? message.ifNoneMatch : null;
    const flightKey = `${message.url}|${clientEtag || ""}`;

    let entry = flights.get(flightKey);
    if (!entry) {
      entry = startFlight(flightKey, message.url, clientEtag);
    }

    const subKey = requestId || Symbol("anon");
    entry.subscribers.add(subKey);
    if (requestId) reqMap.set(requestId, flightKey);

    entry.promise.then((res) => {
      entry.subscribers.delete(subKey);
      if (requestId) reqMap.delete(requestId);
      sendResponse(res);
    });

    return true;
  };
}

const extensionRuntime =
  typeof chrome !== "undefined" && chrome?.runtime?.onMessage
    ? chrome.runtime
    : globalThis.browser?.runtime?.onMessage
      ? globalThis.browser.runtime
      : null;

if (extensionRuntime) {
  extensionRuntime.onMessage.addListener(createBackgroundHandler());
}
