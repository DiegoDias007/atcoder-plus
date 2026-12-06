import assert from "node:assert/strict";
import test from "node:test";
import { createAtCoderClient } from "../src/atcoder/client.js";
import {
  createUpsolveStandingsFeature,
  startDocumentStartPrefetch,
} from "../src/features/upsolve-standings/index.js";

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

test("upsolve feature starts fetching early before tbody mounts and defers network profile hydration until table harvest", async () => {
  const local = createMemoryStorage();
  const requestedUrls = [];
  const endTimeMs = Date.now() - 60_000;

  const client = createAtCoderClient({
    localStorageImpl: local,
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

  let vueFavOnly = null;
  const pageContext = {
    isReady: () => true,
    isPageReload: () => false,
    get: () => ({
      contestScreenName: "abc400",
      userScreenName: "DiegoDias007",
      endTimeMs,
      favorites: ["friend2"],
      vueFavOnly,
      storedFavOnly: true,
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

  // Early start with tbody = null (while AtCoder standings/json is still downloading)
  await feature.maybeStartLoad({ tbody: null, taskScreenNames: [] });

  assert.equal(
    requestedUrls.filter((u) => u.includes("/submissions")).length,
    2,
    "should fetch both current user and favorite before tbody exists"
  );
  assert.equal(
    requestedUrls.filter((u) => u.includes("/users/")).length,
    0,
    "should not fire network profile fetches before table rows are harvested"
  );
  assert.ok(renderCount >= 1);

  // Calling again with a mounted tbody should NOT re-fetch already started users,
  // and should now trigger deferred profile hydration for uncached non-participants
  vueFavOnly = true;
  const fakeTbody = { children: [] };
  const prevSubCount = requestedUrls.filter((u) => u.includes("/submissions")).length;
  await feature.maybeStartLoad({
    tbody: fakeTbody,
    taskScreenNames: ["abc400_a", "abc400_b", "abc400_c"],
  });
  // Flush microtasks for async profile hydration
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(
    requestedUrls.filter((u) => u.includes("/submissions")).length,
    prevSubCount,
    "should not re-fetch users already fetched during early start"
  );
  assert.equal(
    requestedUrls.filter((u) => u.includes("/users/friend2")).length,
    1,
    "should hydrate missing non-participant profile once table is harvested"
  );
});

test("upsolve feature paints cached rows immediately on reload (SWR) and revalidates in background", async () => {
  const local = createMemoryStorage();
  const endTimeMs = Date.now() - 60_000;
  let resolveFetch = null;

  const client = createAtCoderClient({
    localStorageImpl: local,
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
      storedFavOnly: true,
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

  // Kick off reload load (network is still pending!)
  const loadPromise = feature.maybeStartLoad({ tbody: null, taskScreenNames: [] });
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

test("startDocumentStartPrefetch reuses in-flight Wave-1 page-1 promises without duplicate requests", async () => {
  const local = createMemoryStorage();
  local.setItem("fav", JSON.stringify(["quiet_friend", "active_friend"]));
  local.setItem("favOnly", "true");
  const endTimeMs = Date.now() - 60_000;
  const fetchedUrls = [];

  const client = createAtCoderClient({
    localStorageImpl: local,
    maxConcurrency: 2,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      return { ok: true, status: 200, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: (url) => {
      if (url.includes("f.User=active_friend") && url.includes("page=1")) {
        return {
          submissions: [
            {
              submissionId: 701,
              timestampMs: endTimeMs + 20_000,
              taskScreenName: "abc400_d",
              score: 400,
              status: "AC",
              submissionUrl: "/contests/abc400/submissions/701",
            },
          ],
          hasNextPage: true,
          userRatingClass: "user-blue",
        };
      }
      if (url.includes("f.User=active_friend") && url.includes("page=2")) {
        return {
          submissions: [
            {
              submissionId: 700,
              timestampMs: endTimeMs + 10_000,
              taskScreenName: "abc400_c",
              score: 300,
              status: "AC",
              submissionUrl: "/contests/abc400/submissions/700",
            },
          ],
          hasNextPage: false,
          userRatingClass: "user-blue",
        };
      }
      return { submissions: [], hasNextPage: false, userRatingClass: null };
    },
  });

  client.writeLastUser("DiegoDias007");
  client.recordUpsolveActivity("active_friend", "abc399", true);

  // Wave size = maxConcurrency (2): should prioritize DiegoDias007 + active_friend at document_start
  const prefetched = startDocumentStartPrefetch({
    contestId: "abc400",
    isVirtualStandings: false,
    client,
    isPageReload: false,
  });
  assert.deepEqual(prefetched, ["DiegoDias007", "active_friend"]);

  // Now simulate document_end mounting and running maybeStartLoad with the SAME client
  const pageContext = {
    isReady: () => true,
    isPageReload: () => false,
    get: () => ({
      contestScreenName: "abc400",
      userScreenName: "DiegoDias007",
      endTimeMs,
      favorites: ["quiet_friend", "active_friend"],
      vueFavOnly: true,
      storedFavOnly: true,
    }),
  };

  const feature = createUpsolveStandingsFeature({
    contestId: "abc400",
    isVirtualStandings: false,
    pageContext,
    client,
    harvester: createFakeHarvester(),
    scheduleRender: () => {},
  });

  await feature.maybeStartLoad({ tbody: null, taskScreenNames: [] });

  // DiegoDias007 (page 1), active_friend (page 1 + page 2), quiet_friend (page 1) = exactly 4 requests total (no duplicate page=1!)
  assert.equal(fetchedUrls.length, 4);
  assert.equal(
    fetchedUrls.filter((u) => u.includes("f.User=active_friend") && u.includes("page=1")).length,
    1
  );
  assert.equal(
    fetchedUrls.filter((u) => u.includes("f.User=active_friend") && u.includes("page=2")).length,
    1
  );

  const cachedActive = client.readContestUserUpsolvesCache("abc400", ["active_friend"]);
  assert.deepEqual(
    cachedActive.entries.get("active_friend").submissions.map((s) => s.submissionId),
    [701, 700]
  );
});

test("startDocumentStartPrefetch skips when favOnly is false or on virtual standings", () => {
  const local = createMemoryStorage();
  local.setItem("fav", JSON.stringify(["friend2"]));
  local.setItem("favOnly", "false");
  let fetchCount = 0;

  const client = createAtCoderClient({
    localStorageImpl: local,
    fetchImpl: async () => {
      fetchCount++;
      return { ok: true, status: 200, text: async () => "" };
    },
  });

  assert.deepEqual(
    startDocumentStartPrefetch({
      contestId: "abc400",
      isVirtualStandings: false,
      client,
    }),
    []
  );
  local.setItem("favOnly", "true");
  assert.deepEqual(
    startDocumentStartPrefetch({
      contestId: "abc400",
      isVirtualStandings: true,
      client,
    }),
    []
  );
  assert.equal(fetchCount, 0);
});
