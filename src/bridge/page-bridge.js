const MESSAGE_SOURCE = "atcoder-upsolve-bridge";
const REQUEST_SOURCE = "atcoder-upsolve-content";

function toTimestampMs(v) {
  if (v == null) return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "object" && typeof v.valueOf === "function") {
    const ms = v.valueOf();
    if (typeof ms === "number" && Number.isFinite(ms)) return ms;
  }
  if (typeof v === "string") {
    const ms = Date.parse(
      v
        .trim()
        .replace(" ", "T")
        .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
    );
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function readFavorites() {
  const raw = window.favSet;
  if (raw instanceof Set) return Array.from(raw).filter((u) => typeof u === "string" && u);
  if (Array.isArray(raw)) return raw.filter((u) => typeof u === "string" && u);
  if (raw && typeof raw === "object") return Object.keys(raw).filter((k) => Boolean(raw[k]));
  try {
    const parsed = JSON.parse(window.localStorage.getItem("fav") || "null");
    if (Array.isArray(parsed)) return parsed.filter((u) => typeof u === "string" && u);
  } catch {}
  return [];
}

function readVueFavOnly() {
  try {
    const vm = document.getElementById("vue-standings")?.__vue__;
    if (typeof vm?.favOnly === "boolean") return vm.favOnly;
    if (typeof vm?.$data?.favOnly === "boolean") return vm.$data.favOnly;
  } catch {}
  return null;
}

function publishContext() {
  window.postMessage(
    {
      source: MESSAGE_SOURCE,
      type: "CONTEXT",
      payload: {
        contestScreenName:
          typeof window.contestScreenName === "string" ? window.contestScreenName : null,
        userScreenName:
          typeof window.userScreenName === "string" && window.userScreenName
            ? window.userScreenName
            : null,
        startTimeMs: toTimestampMs(window.startTime),
        endTimeMs: toTimestampMs(window.endTime),
        favorites: readFavorites(),
        vueFavOnly: readVueFavOnly(),
      },
    },
    window.location.origin
  );
}

window.addEventListener("message", (event) => {
  if (
    event.source === window &&
    event.origin === window.location.origin &&
    event.data?.source === REQUEST_SOURCE &&
    event.data.type === "REQUEST_CONTEXT"
  ) {
    publishContext();
  }
});

publishContext();
