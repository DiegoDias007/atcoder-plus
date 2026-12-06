import assert from "node:assert/strict";
import test from "node:test";
import { createAtCoderClient } from "../src/atcoder/client.js";
import { createUpsolveStandingsFeature } from "../src/features/upsolve-standings/index.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

function createFakeHarvester() {
  const meta = new Map();
  return {
    mergeUserMeta(username, patch) {
      const key = username.toLowerCase();
      meta.set(key, { ...(meta.get(key) || {}), ...patch });
    },
    getUserMeta(username) {
      return meta.get(username.toLowerCase()) || null;
    },
  };
}

test("upsolve feature waits until tbody mounts before fetching and defers profile hydration until submissions finish", async () => {
  const local = createMemoryStorage();
  const requestedUrls = [];
  const endTimeMs = Date.now() - 60_000;

  const client = createAtCoderClient({
    localStorageImpl: local,
    minRequestIntervalMs: 0,
    fetchImpl: async (url) => {
      requestedUrls.push(url);
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: (url) => {
      if (url.includes("f.User=friend2")) {
        return {
          submissions: [
            {
              submissionId: 500,
              timestampMs: endTimeMs + 10_000,
              taskScreenName: "abc400_c",
              score: 300,
              status: "AC",
              submissionUrl: "/contests/abc400/submissions/500",
            },
          ],
          hasNextPage: false,
          userRatingClass: "user-cyan",
        };
      }
      return { submissions: [], hasNextPage: false, userRatingClass: null };
    },
    parseUserProfile: () => ({
      ratingClass: "user-cyan",
      flagSrc: "/flag/BR.png",
      iconSrc: "/icon/cyan.png",
    }),
  });

  const pageContext = {
    isReady: () => true,
    isPageReload: () => false,
    get: () => ({
      contestScreenName: "abc400",
      userScreenName: "DiegoDias007",
      endTimeMs,
      favorites: ["friend2"],
      vueFavOnly: true,
    }),
  };

  let renderCount = 0;
  const feature = createUpsolveStandingsFeature({
    contestId: "abc400",
    isVirtualStandings: false,
    pageContext,
    client,
    harvester: createFakeHarvester(),
    scheduleRender: () => {
      renderCount++;
    },
  });

  // Before tbody exists (while AtCoder standings/json is loading), no network requests should fire
  await feature.maybeStartLoad({ tbody: null, taskScreenNames: [] });
  assert.equal(requestedUrls.length, 0, "must not fetch before #standings-tbody mounts");

  // Once tbody mounts, submissions fetch and then missing non-participant profile hydrates
  const fakeTbody = { children: [] };
  await feature.maybeStartLoad({
    tbody: fakeTbody,
    taskScreenNames: ["abc400_a", "abc400_b", "abc400_c"],
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(
    requestedUrls.filter((u) => u.includes("/submissions")).length,
    2,
    "should fetch both current user and favorite once tbody mounts"
  );
  assert.equal(
    requestedUrls.filter((u) => u.includes("/users/friend2")).length,
    1,
    "should hydrate missing non-participant profile after submissions complete"
  );
  assert.ok(
    requestedUrls.findIndex((u) => u.includes("/users/friend2")) >
      requestedUrls.findLastIndex((u) => u.includes("/submissions")),
    "should defer profile hydration until after submission fetches"
  );
  assert.ok(renderCount >= 1);

  // Repeat calls for the same page must not re-fetch already started users
  const prevTotal = requestedUrls.length;
  await feature.maybeStartLoad({
    tbody: fakeTbody,
    taskScreenNames: ["abc400_a", "abc400_b", "abc400_c"],
  });
  assert.equal(requestedUrls.length, prevTotal);
});

test("upsolve feature paints cached rows immediately on reload (SWR) and revalidates in background", async () => {
  const local = createMemoryStorage();
  const endTimeMs = Date.now() - 60_000;
  let resolveFetch = null;

  const client = createAtCoderClient({
    localStorageImpl: local,
    minRequestIntervalMs: 0,
    fetchImpl: async (url) => {
      await new Promise((resolve) => {
        resolveFetch = resolve;
      });
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: () => ({
      submissions: [
        {
          submissionId: 501,
          timestampMs: endTimeMs + 20_000,
          taskScreenName: "abc400_d",
          score: 400,
          status: "AC",
          submissionUrl: "/contests/abc400/submissions/501",
        },
        {
          submissionId: 500,
          timestampMs: endTimeMs + 10_000,
          taskScreenName: "abc400_c",
          score: 300,
          status: "AC",
          submissionUrl: "/contests/abc400/submissions/500",
        },
      ],
      hasNextPage: false,
      userRatingClass: "user-cyan",
    }),
  });

  // Seed persistent cache from an earlier visit
  client.writeContestUserUpsolveCache("abc400", "friend2", {
    submissions: [
      {
        submissionId: 500,
        timestampMs: endTimeMs + 10_000,
        taskScreenName: "abc400_c",
        score: 300,
        status: "AC",
        submissionUrl: "/contests/abc400/submissions/500",
      },
    ],
    userRatingClass: "user-cyan",
  });

  const pageContext = {
    isReady: () => true,
    isPageReload: () => true,
    get: () => ({
      contestScreenName: "abc400",
      userScreenName: null,
      endTimeMs,
      favorites: ["friend2"],
      vueFavOnly: true,
    }),
  };

  let renders = 0;
  const feature = createUpsolveStandingsFeature({
    contestId: "abc400",
    isVirtualStandings: false,
    pageContext,
    client,
    harvester: createFakeHarvester(),
    scheduleRender: () => {
      renders++;
    },
  });

  // Kick off reload load once tbody is mounted (network is still pending!)
  const fakeTbody = { children: [] };
  const loadPromise = feature.maybeStartLoad({ tbody: fakeTbody, taskScreenNames: [] });
  assert.equal(renders, 1, "should schedule immediate SWR render from cache before fetch resolves");

  // Complete background revalidation
  resolveFetch();
  await loadPromise;

  const updated = client.readContestUserUpsolvesCache("abc400", ["friend2"]);
  assert.deepEqual(
    updated.entries.get("friend2").submissions.map((s) => s.submissionId),
    [501, 500]
  );
});
