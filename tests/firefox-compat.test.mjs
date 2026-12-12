import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  FIREFOX_GECKO_ID,
  FIREFOX_MIN_VERSION,
  createFirefoxManifest,
} from "../scripts/manifest.mjs";
import { createPageContext } from "../src/bridge/page-context.js";
import { createKvStore } from "../src/storage/kv-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

test("createFirefoxManifest converts Chrome MV3 manifest to Firefox MV3 without mutating input", async () => {
  const raw = await readFile(path.join(rootDir, "manifest.json"), "utf8");
  const chromeManifest = JSON.parse(raw);
  const snapshot = structuredClone(chromeManifest);

  const firefoxManifest = createFirefoxManifest(chromeManifest);

  assert.deepEqual(chromeManifest, snapshot, "must not mutate Chrome manifest");
  assert.equal(firefoxManifest.manifest_version, 3);
  assert.equal(firefoxManifest.background.service_worker, undefined);
  assert.deepEqual(firefoxManifest.background.scripts, ["background.js"]);
  assert.equal(firefoxManifest.browser_specific_settings?.gecko?.id, FIREFOX_GECKO_ID);
  assert.equal(
    firefoxManifest.browser_specific_settings?.gecko?.strict_min_version,
    FIREFOX_MIN_VERSION
  );
  assert.deepEqual(firefoxManifest.browser_specific_settings?.gecko?.data_collection_permissions, {
    required: ["browsingActivity", "websiteContent"],
  });
  assert.deepEqual(firefoxManifest.permissions, chromeManifest.permissions);
  assert.deepEqual(firefoxManifest.host_permissions, chromeManifest.host_permissions);
  assert.deepEqual(firefoxManifest.content_scripts, chromeManifest.content_scripts);
});

test("createPageContext accepts messages from Firefox wrappedJSObject window source", () => {
  const listeners = new Set();
  const wrappedWindow = {};
  const fakeWindow = {
    location: { origin: "https://atcoder.jp" },
    wrappedJSObject: wrappedWindow,
    postMessage() {},
    addEventListener(type, fn) {
      if (type === "message") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") listeners.delete(fn);
    },
  };

  const prevWindow = globalThis.window;
  globalThis.window = fakeWindow;
  try {
    const ctx = createPageContext("abc400", { readyTimeoutMs: 5000 });
    const dispatch = (event) => {
      for (const fn of listeners) fn(event);
    };

    // Foreign source must be ignored
    dispatch({
      source: {},
      origin: "https://atcoder.jp",
      data: {
        source: "atcoder-upsolve-bridge",
        type: "CONTEXT",
        payload: { userScreenName: "evil" },
      },
    });
    assert.equal(ctx.get().userScreenName, null);

    // Firefox Xray unwrapped page window must be accepted
    dispatch({
      source: wrappedWindow,
      origin: "https://atcoder.jp",
      data: {
        source: "atcoder-upsolve-bridge",
        type: "CONTEXT",
        payload: { userScreenName: "tourist", favorites: ["alice"], vueFavOnly: true },
      },
    });
    assert.equal(ctx.isReady(), true);
    assert.equal(ctx.get().userScreenName, "tourist");
    assert.deepEqual(ctx.get().favorites, ["alice"]);
    assert.equal(ctx.get().vueFavOnly, true);

    ctx.destroy();
  } finally {
    if (prevWindow === undefined) Reflect.deleteProperty(globalThis, "window");
    else globalThis.window = prevWindow;
  }
});

test("createKvStore falls back to Promise-based browser.storage.local when chrome.storage is absent", async () => {
  const backing = new Map();
  const prevChrome = globalThis.chrome;
  const prevBrowser = globalThis.browser;

  Reflect.deleteProperty(globalThis, "chrome");
  globalThis.browser = {
    storage: {
      local: {
        async get(keys) {
          const out = {};
          for (const key of keys) {
            if (backing.has(key)) out[key] = backing.get(key);
          }
          return out;
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) backing.set(k, v);
        },
        async remove(keys) {
          for (const key of keys) backing.delete(key);
        },
      },
    },
  };

  try {
    const store = createKvStore();
    assert.equal(store.isAsync, true);
    assert.equal(await store.set("k1", { ok: true }), true);
    assert.deepEqual(await store.get("k1"), { ok: true });
    assert.deepEqual(await store.getMany(["k1", "missing"]), { k1: { ok: true } });
    await store.remove("k1");
    assert.equal(await store.get("k1"), null);
  } finally {
    if (prevChrome === undefined) Reflect.deleteProperty(globalThis, "chrome");
    else globalThis.chrome = prevChrome;
    if (prevBrowser === undefined) Reflect.deleteProperty(globalThis, "browser");
    else globalThis.browser = prevBrowser;
  }
});
