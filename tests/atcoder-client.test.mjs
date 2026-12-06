import assert from "node:assert/strict";
import test from "node:test";
import { createAtCoderClient } from "../src/atcoder/client.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  };
}

test("AtCoder client caches contest upsolves respecting TTL and normalized user keys", () => {
  const session = createMemoryStorage();
  let now = 1_000_000;

  const client = createAtCoderClient({
    sessionStorageImpl: session,
    nowImpl: () => now,
    upsolveCacheTtlMs: 60_000,
  });

  const rows = [{ username: "friend2", totalScore: 300 }];
  client.writeContestUpsolvesCache("abc400", ["friend2", "DiegoDias007"], rows);

  // Order and casing should not matter
  assert.deepEqual(client.readContestUpsolvesCache("abc400", ["diegodias007", "FRIEND2"]), rows);
  // Different user set misses cache
  assert.equal(client.readContestUpsolvesCache("abc400", ["friend2"]), null);
  // Expired TTL misses cache
  now += 61_000;
  assert.equal(client.readContestUpsolvesCache("abc400", ["friend2", "DiegoDias007"]), null);
});

test("AtCoder client retries HTTP 429 once and stops pagination when contest period is reached", async () => {
  const endTimeMs = 1_000;
  let attemptsForPage1 = 0;
  let page2Fetched = false;
  let sleepCalls = 0;

  const client = createAtCoderClient({
    fetchImpl: async (url) => {
      if (url.includes("page=1")) {
        attemptsForPage1++;
        if (attemptsForPage1 === 1) {
          return { ok: false, status: 429, text: async () => "" };
        }
        return { ok: true, status: 200, text: async () => "page1" };
      }
      page2Fetched = true;
      return { ok: true, status: 200, text: async () => "page2" };
    },
    parseHtml: (html) => html,
    parseSubmissions: () => ({
      submissions: [
        { timestampMs: 1_500, taskScreenName: "abc400_c", score: 300, status: "AC" },
        { timestampMs: 900, taskScreenName: "abc400_a", score: 100, status: "AC" },
      ],
      hasNextPage: true,
      userRatingClass: "user-cyan",
    }),
    sleepImpl: async () => {
      sleepCalls++;
    },
  });

  const fetched = new Map();
  await client.fetchContestOutOfContestSubmissions("abc400", ["friend2"], endTimeMs, {
    onUserFetched(username, res) {
      fetched.set(username, res);
    },
  });

  assert.equal(attemptsForPage1, 2);
  assert.equal(sleepCalls, 1);
  assert.equal(page2Fetched, false);
  assert.equal(fetched.get("friend2").userRatingClass, "user-cyan");
  assert.equal(fetched.get("friend2").submissions.length, 1);
  assert.equal(fetched.get("friend2").submissions[0].taskScreenName, "abc400_c");
});

test("AtCoder client deduplicates and caches user profile fetches in localStorage", async () => {
  const local = createMemoryStorage();
  let fetchCount = 0;

  const client = createAtCoderClient({
    localStorageImpl: local,
    fetchImpl: async () => {
      fetchCount++;
      return { ok: true, status: 200, text: async () => "<profile>" };
    },
    parseHtml: (html) => html,
    parseUserProfile: () => ({
      ratingClass: "user-cyan",
      flagSrc: "/flag/BR.png",
      iconSrc: "/icon/cyan.png",
    }),
  });

  const [first, second] = await Promise.all([
    client.fetchUserProfile("friend2"),
    client.fetchUserProfile("FRIEND2"),
  ]);
  const third = await client.fetchUserProfile("friend2");

  assert.equal(fetchCount, 1);
  assert.deepEqual(first, {
    ratingClass: "user-cyan",
    flagSrc: "/flag/BR.png",
    iconSrc: "/icon/cyan.png",
  });
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
});

test("AtCoder client fetches /submissions/me pages and stops early when stopWhen is satisfied", async () => {
  const fetchedPages = [];
  const client = createAtCoderClient({
    fetchImpl: async (url) => {
      fetchedPages.push(url);
      return { ok: true, status: 200, url, text: async () => url };
    },
    parseHtml: (html) => html,
    parseSubmissions: (url) => {
      if (url.includes("page=1")) {
        return {
          submissions: [{ timestampMs: 2000, taskScreenName: "abc400_a", status: "AC" }],
          hasNextPage: true,
        };
      }
      return {
        submissions: [{ timestampMs: 1000, taskScreenName: "abc400_b", status: "AC" }],
        hasNextPage: true,
      };
    },
  });

  const subs = await client.fetchMyContestSubmissions("abc400", {
    stopWhen: (all) => all.length >= 2,
  });

  assert.equal(fetchedPages.length, 2);
  assert.equal(subs.length, 2);
});

test("AtCoder client returns null from fetchMyContestSubmissions when redirected to login", async () => {
  const client = createAtCoderClient({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: "https://atcoder.jp/login?continue=...",
      text: async () => "<html>login</html>",
    }),
  });

  const subs = await client.fetchMyContestSubmissions("abc400");
  assert.equal(subs, null);
});
