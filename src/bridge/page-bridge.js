const MESSAGE_SOURCE = "atcoder-upsolve-bridge";
const REQUEST_SOURCE = "atcoder-upsolve-content";

function toTimestampMs(value) {
  if (value == null) return null;
  if (typeof value === "number") {
    // AtCoder occasionally exposes seconds vs milliseconds depending on object type
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "object" && typeof value.valueOf === "function") {
    const ms = value.valueOf();
    if (typeof ms === "number" && Number.isFinite(ms)) {
      return ms;
    }
  }
  if (typeof value === "string") {
    const normalized = value
      .trim()
      .replace(" ", "T")
      .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function readFavorites() {
  const raw = window.favSet;
  if (raw instanceof Set) {
    return Array.from(raw).filter((u) => typeof u === "string" && u.length > 0);
  }
  if (Array.isArray(raw)) {
    return raw.filter((u) => typeof u === "string" && u.length > 0);
  }
  if (raw && typeof raw === "object") {
    return Object.keys(raw).filter((k) => Boolean(raw[k]));
  }
  try {
    const ls = window.localStorage.getItem("fav");
    if (ls) {
      const parsed = JSON.parse(ls);
      if (Array.isArray(parsed)) {
        return parsed.filter((u) => typeof u === "string" && u.length > 0);
      }
    }
  } catch (_) {
    // Ignore localStorage parse errors
  }
  return [];
}

function readVueFavOnly() {
  try {
    const el = document.getElementById("vue-standings");
    const vm = el?.__vue__;
    if (vm && typeof vm.favOnly === "boolean") {
      return vm.favOnly;
    }
    if (vm?.$data && typeof vm.$data.favOnly === "boolean") {
      return vm.$data.favOnly;
    }
  } catch (_) {
    // Ignore Vue internal access errors
  }
  return null;
}

function readStoredFavOnly() {
  try {
    const raw = window.localStorage.getItem("favOnly");
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "boolean") return parsed;
    }
  } catch (_) {
    // Ignore localStorage parse errors
  }
  return null;
}

function collectContext() {
  return {
    contestScreenName:
      typeof window.contestScreenName === "string" ? window.contestScreenName : null,
    userScreenName:
      typeof window.userScreenName === "string" && window.userScreenName.length > 0
        ? window.userScreenName
        : null,
    startTimeMs: toTimestampMs(window.startTime),
    endTimeMs: toTimestampMs(window.endTime),
    favorites: readFavorites(),
    vueFavOnly: readVueFavOnly(),
    storedFavOnly: readStoredFavOnly(),
  };
}

function publishContext() {
  window.postMessage(
    {
      source: MESSAGE_SOURCE,
      type: "CONTEXT",
      payload: collectContext(),
    },
    window.location.origin
  );
}

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data;
  if (!data || data.source !== REQUEST_SOURCE) return;
  if (data.type === "REQUEST_CONTEXT") {
    publishContext();
  }
});

publishContext();
