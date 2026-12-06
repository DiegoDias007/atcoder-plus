import {
  computeSubmissionWatermark,
  createAtCoderClient,
  mergeSubmissions,
} from "../src/atcoder/client.js";
import {
  aggregateUserUpsolves,
  prioritizeTargetUsers,
  sortUpsolveRows,
} from "../src/features/upsolve-standings/aggregate.js";
import { startDocumentStartPrefetch } from "../src/features/upsolve-standings/index.js";

/**
 * Deterministic discrete-event simulator + benchmark for AtCoder Plus standings fetching.
 * Exercises the real production modules (`createAtCoderClient`, `startDocumentStartPrefetch`,
 * `computeSubmissionWatermark`, `mergeSubmissions`, `prioritizeTargetUsers`,
 * `aggregateUserUpsolves`) against a modeled HTTP/2 AtCoder origin.
 */

const CONFIG = {
  documentStartMs: 10,
  documentEndMs: 200,
  fastTableReadyMs: 550,
  tableReadyMs: 900,
  subPageLatencyMs: 140,
  profileLatencyMs: 110,
  http2StreamLimit: 100,
  contestEndTimeMs: 1_700_000_000_000,
  contestId: "abc400",
};

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

/**
 * Discrete-event virtual clock so simulated network timings are 100% deterministic
 * without wall-clock noise.
 */
function createVirtualClock() {
  let now = 0;
  let seq = 0;
  const queue = [];

  function schedule(delayMs, fn) {
    queue.push({ at: now + delayMs, seq: seq++, fn });
    queue.sort((a, b) => (a.at !== b.at ? a.at - b.at : a.seq - b.seq));
  }

  function wait(delayMs) {
    return new Promise((resolve) => {
      schedule(delayMs, resolve);
    });
  }

  async function drain() {
    while (queue.length > 0) {
      const next = queue.shift();
      now = next.at;
      next.fn();
      for (let i = 0; i < 12; i++) {
        await Promise.resolve();
      }
    }
  }

  return {
    now: () => now,
    wait,
    drain,
  };
}

function buildWorkload({ totalFriends = 30, extraHeavy = false } = {}) {
  const endTime = CONFIG.contestEndTimeMs;
  const users = ["DiegoDias007"];
  for (let i = 1; i <= totalFriends; i++) {
    users.push(`friend_${String(i).padStart(2, "0")}`);
  }

  const pageSpecs = new Map([
    ["DiegoDias007", { pages: 2, nonParticipant: false }],
    ["friend_06", { pages: 3, nonParticipant: true }],
    ["friend_11", { pages: 1, nonParticipant: false }],
    ["friend_15", { pages: 3, nonParticipant: true }],
    ["friend_19", { pages: 1, nonParticipant: false }],
    ["friend_23", { pages: 2, nonParticipant: true }],
    ["friend_27", { pages: 3, nonParticipant: true }],
    ["friend_30", { pages: 1, nonParticipant: false }],
  ]);

  if (extraHeavy && totalFriends >= 50) {
    pageSpecs.set("friend_34", { pages: 3, nonParticipant: true });
    pageSpecs.set("friend_40", { pages: 2, nonParticipant: false });
    pageSpecs.set("friend_45", { pages: 2, nonParticipant: true });
    pageSpecs.set("friend_49", { pages: 1, nonParticipant: false });
  }

  const userPages = new Map();
  let nextSubId = 50_000_000;

  for (const username of users) {
    const spec = pageSpecs.get(username);
    if (!spec) {
      userPages.set(username, [[]]);
      continue;
    }

    const pages = [];
    for (let p = 0; p < spec.pages; p++) {
      const subs = [];
      for (let k = 0; k < 15; k++) {
        const subId = nextSubId--;
        const isLast = p === spec.pages - 1 && k === 14;
        subs.push({
          submissionId: subId,
          timestampMs: isLast ? endTime - 60_000 : endTime + (spec.pages - p) * 100_000 - k * 1_000,
          taskScreenName: `abc400_${["a", "b", "c", "d", "e"][k % 5]}`,
          score: k === 0 ? 400 : 0,
          status: k === 0 ? "AC" : "WA",
          submissionUrl: `/contests/abc400/submissions/${subId}`,
        });
      }
      pages.push(subs);
    }
    userPages.set(username, pages);
  }

  return {
    users,
    currentUser: "DiegoDias007",
    upsolvers: new Set(pageSpecs.keys()),
    nonParticipantUpsolvers: new Set(
      [...pageSpecs.entries()].filter(([, v]) => v.nonParticipant).map(([k]) => k)
    ),
    userPages,
  };
}

/**
 * Simulated AtCoder HTTP/2 origin with optional 429 burst injection.
 */
function createOriginServer(clock, userPages, { rateLimitWindowMs = null } = {}) {
  let activeStreams = 0;
  const waitQueue = [];
  let submissionRequests = 0;
  let profileRequests = 0;
  let rateLimitResponses = 0;

  async function acquireStream() {
    if (activeStreams < CONFIG.http2StreamLimit) {
      activeStreams++;
      return;
    }
    await new Promise((resolve) => waitQueue.push(resolve));
    activeStreams++;
  }

  function releaseStream() {
    activeStreams--;
    if (waitQueue.length > 0) {
      const next = waitQueue.shift();
      next();
    }
  }

  async function fetchImpl(url) {
    await acquireStream();
    try {
      if (url.startsWith("/users/")) {
        profileRequests++;
        await clock.wait(CONFIG.profileLatencyMs);
        return { ok: true, status: 200, text: async () => url };
      }

      submissionRequests++;
      const reqStart = clock.now();
      await clock.wait(CONFIG.subPageLatencyMs);
      if (
        rateLimitWindowMs &&
        reqStart >= rateLimitWindowMs.start &&
        reqStart <= rateLimitWindowMs.end
      ) {
        rateLimitResponses++;
        return { ok: false, status: 429, text: async () => "" };
      }
      return { ok: true, status: 200, text: async () => url };
    } finally {
      releaseStream();
    }
  }

  function parseSubmissions(url) {
    const u = new URL(`https://atcoder.jp${url}`);
    const username = u.searchParams.get("f.User");
    const page = Number.parseInt(u.searchParams.get("page") || "1", 10);
    const pages = userPages.get(username) || [[]];
    const submissions = pages[page - 1] || [];
    return {
      submissions,
      hasNextPage: page < pages.length,
      userRatingClass: submissions.length > 0 ? "user-cyan" : null,
    };
  }

  function parseUserProfile() {
    return { ratingClass: "user-cyan", flagSrc: "/flag/BR.png", iconSrc: "/icon/cyan.png" };
  }

  return {
    fetchImpl,
    parseSubmissions,
    parseUserProfile,
    getStats: () => ({
      submissionRequests,
      profileRequests,
      rateLimitResponses,
      totalRequests: submissionRequests + profileRequests,
    }),
  };
}

/**
 * Simulate one standings visit under a given combination of options:
 * - opt1: persistent per-user localStorage cache + SWR
 * - opt2: early start at document_end=200ms (vs tableReadyMs)
 * - opt3: incremental delta pagination
 * - opt4: prioritize active upsolvers + defer profile hydration
 * - coldOpt2: HTTP/2 concurrency 10 + AIMD 3-retry 429 backoff (vs concurrency 6 + 1 retry)
 * - coldOpt3: document_start=10ms Wave-1 prefetch
 */
async function simulateVisit({
  flags,
  workload,
  users,
  localStorage,
  sessionStorage,
  tableReadyMs = CONFIG.tableReadyMs,
  isReload = false,
  newSubmissionUsers = [],
  knownActivity = false,
  rateLimitWindowMs = null,
}) {
  const { opt1, opt2, opt3, opt4, coldOpt2 = false, coldOpt3 = false } = flags;

  const pagesCopy = new Map();
  for (const [u, pages] of workload.userPages.entries()) {
    pagesCopy.set(
      u,
      pages.map((p) => [...p])
    );
  }
  for (const u of newSubmissionUsers) {
    const pages = pagesCopy.get(u);
    if (pages?.[0]) {
      const topId = (pages[0][0]?.submissionId || 60_000_000) + 100;
      pages[0].unshift({
        submissionId: topId,
        timestampMs: CONFIG.contestEndTimeMs + 999_000,
        taskScreenName: "abc400_f",
        score: 500,
        status: "AC",
        submissionUrl: `/contests/abc400/submissions/${topId}`,
      });
    }
  }

  // Seed AtCoder localStorage keys that already exist on the user's browser
  localStorage.setItem("fav", JSON.stringify(users.filter((u) => u !== workload.currentUser)));
  localStorage.setItem("favOnly", "true");

  const clock = createVirtualClock();
  const origin = createOriginServer(clock, pagesCopy, { rateLimitWindowMs });
  const nowBase = 1_000_000_000;

  const client = createAtCoderClient({
    fetchImpl: origin.fetchImpl,
    parseHtml: (h) => h,
    parseSubmissions: origin.parseSubmissions,
    parseUserProfile: origin.parseUserProfile,
    localStorageImpl: localStorage,
    sessionStorageImpl: sessionStorage,
    sleepImpl: (ms) => clock.wait(ms),
    nowImpl: () => nowBase + clock.now(),
    randomImpl: () => 0.5, // Deterministic jitter = 1.0x
    maxConcurrency: coldOpt2 ? 10 : 6,
    minConcurrency: coldOpt2 ? 2 : 6,
    maxRateLimitRetries: coldOpt2 ? 3 : 1,
    rateLimitBackoffMs: 600,
    upsolveCacheTtlMs: 5 * 60 * 1000,
  });

  client.writeLastUser(workload.currentUser);
  if (knownActivity) {
    for (const u of workload.upsolvers) {
      client.recordUpsolveActivity(u, "abc398", true);
      client.recordUpsolveActivity(u, "abc399", true);
    }
  }

  const startAtMs = opt2 ? CONFIG.documentEndMs : tableReadyMs;
  const visibleUpsolvers = new Set();
  const fetchedUsers = new Set();
  const userSubs = new Map();
  const requestedProfiles = new Set();

  let firstRowAtMs = null;
  let allRowsAtMs = null;
  let submissionsDoneAtMs = null;

  const expectedUpsolverCount = users.filter((u) => workload.upsolvers.has(u)).length;

  function recordRender() {
    if (visibleUpsolvers.size > 0 && firstRowAtMs == null) {
      firstRowAtMs = clock.now();
    }
    if (visibleUpsolvers.size >= expectedUpsolverCount && allRowsAtMs == null) {
      allRowsAtMs = clock.now();
    }
  }

  function hydrateProfiles(targetList, { immediate }) {
    const toFetch = [];
    for (const u of targetList) {
      if (!workload.nonParticipantUpsolvers.has(u)) continue;
      if (requestedProfiles.has(u)) continue;
      if (client.readCachedUserProfile(u)) {
        requestedProfiles.add(u);
        continue;
      }
      requestedProfiles.add(u);
      toFetch.push(u);
    }
    if (toFetch.length === 0) return Promise.resolve();
    if (immediate) {
      return Promise.all(toFetch.map((u) => client.fetchUserProfile(u)));
    }
    return client.fetchUserProfiles(toFetch);
  }

  const runPromise = (async () => {
    // Cold-Start #3: fire Wave-1 page=1 prefetch at document_start=10ms
    if (coldOpt3) {
      await clock.wait(CONFIG.documentStartMs);
      startDocumentStartPrefetch({
        contestId: CONFIG.contestId,
        isVirtualStandings: false,
        client,
        isPageReload: isReload,
      });
      await clock.wait(Math.max(0, startAtMs - clock.now()));
    } else {
      await clock.wait(startAtMs);
    }

    let usersToFetch = [...users];
    let baselineCacheHit = false;

    if (opt1) {
      const { entries } = client.readContestUserUpsolvesCache(CONFIG.contestId, users, {
        forceStale: isReload,
      });
      for (const [key, entry] of entries.entries()) {
        userSubs.set(key, entry.submissions);
        const agg = aggregateUserUpsolves(
          entry.username,
          entry.submissions,
          CONFIG.contestEndTimeMs,
          null
        );
        if (agg.hasAnyActivity) visibleUpsolvers.add(entry.username);
      }
      if (visibleUpsolvers.size > 0) recordRender();
      usersToFetch = users.filter((u) => !entries.get(u.toLowerCase())?.isFresh);
    } else {
      if (!isReload) {
        const raw = sessionStorage.getItem(`au_upsolve_v3_${CONFIG.contestId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          const usersKey = [...users]
            .map((u) => u.toLowerCase())
            .sort()
            .join(",");
          if (
            nowBase + clock.now() - parsed.savedAt <= 5 * 60 * 1000 &&
            parsed.usersKey === usersKey
          ) {
            baselineCacheHit = true;
            for (const row of parsed.rows) visibleUpsolvers.add(row.username);
            recordRender();
            usersToFetch = [];
          }
        }
      }
      if (opt3 && !baselineCacheHit) {
        const { entries } = client.readContestUserUpsolvesCache(CONFIG.contestId, users, {
          forceStale: true,
        });
        for (const [key, entry] of entries.entries()) {
          userSubs.set(key, entry.submissions);
        }
      }
    }

    if (usersToFetch.length === 0) {
      submissionsDoneAtMs = clock.now();
      return;
    }

    if (opt4) {
      const activeSet = new Set([...visibleUpsolvers].map((u) => u.toLowerCase()));
      usersToFetch = prioritizeTargetUsers(usersToFetch, {
        currentUser: workload.currentUser,
        cachedActiveUsers: activeSet,
        activityStats: client.readUpsolveActivity(),
      });
    }

    const inFlightProfilePromises = [];

    await client.fetchContestOutOfContestSubmissions(
      CONFIG.contestId,
      usersToFetch,
      CONFIG.contestEndTimeMs,
      {
        getUserWatermark: opt3
          ? (username) => {
              const cached = userSubs.get(username.toLowerCase());
              if (!cached || cached.length === 0) return null;
              return computeSubmissionWatermark(cached);
            }
          : undefined,
        onUserFetched(username, { submissions, userRatingClass, incremental }) {
          fetchedUsers.add(username.toLowerCase());
          const key = username.toLowerCase();
          const prev = userSubs.get(key) || [];
          const merged = incremental ? mergeSubmissions(submissions, prev) : submissions;
          userSubs.set(key, merged);
          if (opt1 || opt3) {
            client.writeContestUserUpsolveCache(CONFIG.contestId, username, {
              submissions: merged,
              userRatingClass,
            });
          }

          const agg = aggregateUserUpsolves(username, merged, CONFIG.contestEndTimeMs, null);
          if (agg.hasAnyActivity) {
            visibleUpsolvers.add(username);
            if (opt4) client.recordUpsolveActivity(username, CONFIG.contestId, true);
            recordRender();
            if (!opt4) {
              inFlightProfilePromises.push(hydrateProfiles([username], { immediate: true }));
            }
          }
        },
      }
    );

    submissionsDoneAtMs = clock.now();

    if (!opt1) {
      const rows = sortUpsolveRows(
        [...userSubs.entries()]
          .map(([key, subs]) =>
            aggregateUserUpsolves(
              users.find((u) => u.toLowerCase() === key) || key,
              subs,
              CONFIG.contestEndTimeMs,
              null
            )
          )
          .filter((r) => r.hasAnyActivity)
      );
      const usersKey = [...users]
        .map((u) => u.toLowerCase())
        .sort()
        .join(",");
      sessionStorage.setItem(
        `au_upsolve_v3_${CONFIG.contestId}`,
        JSON.stringify({ savedAt: nowBase + clock.now(), usersKey, rows })
      );
    }

    if (opt4) {
      if (clock.now() < tableReadyMs) {
        await clock.wait(tableReadyMs - clock.now());
      }
      await hydrateProfiles([...visibleUpsolvers], { immediate: false });
    } else {
      await Promise.all(inFlightProfilePromises);
    }
  })();

  await clock.drain();
  await runPromise;

  const stats = origin.getStats();
  const afterTable = (t) => (t == null ? null : Math.max(0, t - tableReadyMs));
  const droppedUsers = users.length - fetchedUsers.size;

  return {
    firstRowFromNavMs: firstRowAtMs,
    allRowsFromNavMs: allRowsAtMs,
    submissionsDoneFromNavMs: submissionsDoneAtMs,
    firstRowAfterTableMs: afterTable(firstRowAtMs),
    allRowsAfterTableMs: afterTable(allRowsAtMs),
    submissionsDoneAfterTableMs: afterTable(submissionsDoneAtMs),
    submissionRequests: stats.submissionRequests,
    profileRequests: stats.profileRequests,
    rateLimitResponses: stats.rateLimitResponses,
    totalRequests: stats.totalRequests,
    droppedUsers,
    finalConcurrencyLimit: client.getConcurrencyLimit(),
  };
}

function formatMs(ms) {
  return ms == null ? "dropped" : `${ms}ms`;
}

function printTable(title, rows) {
  console.log(`\n=== ${title} ===`);
  console.table(rows);
}

async function main() {
  const stdWorkload = buildWorkload({ totalFriends: 30, extraHeavy: false });
  const largeWorkload = buildWorkload({ totalFriends: 50, extraHeavy: true });

  const coldVariants = [
    {
      name: "0. Original Baseline (conc=6, table_ready)",
      flags: {
        opt1: false,
        opt2: false,
        opt3: false,
        opt4: false,
        coldOpt2: false,
        coldOpt3: false,
      },
    },
    {
      name: "1. Previous (Opts 1-4, conc=6, doc_end)",
      flags: { opt1: true, opt2: true, opt3: true, opt4: true, coldOpt2: false, coldOpt3: false },
    },
    {
      name: "2. + Cold #2 only (HTTP/2 conc=10 + AIMD)",
      flags: { opt1: true, opt2: true, opt3: true, opt4: true, coldOpt2: true, coldOpt3: false },
    },
    {
      name: "3. + Cold #3 only (doc_start Wave-1)",
      flags: { opt1: true, opt2: true, opt3: true, opt4: true, coldOpt2: false, coldOpt3: true },
    },
    {
      name: "4. Full Stack (Opts 1-4 + Cold #2 + #3)",
      flags: { opt1: true, opt2: true, opt3: true, opt4: true, coldOpt2: true, coldOpt3: true },
    },
  ];

  console.log("AtCoder Plus Cold-Start Standings Fetch Benchmark (HTTP/2)");
  console.log(
    `Timing: document_start=${CONFIG.documentStartMs}ms, document_end=${CONFIG.documentEndMs}ms, sub_page=${CONFIG.subPageLatencyMs}ms, profile=${CONFIG.profileLatencyMs}ms\n`
  );

  // Cold-Start A: 31 users (8 upsolvers, 39 pages), fast contest table (550ms)
  const coldARows = [];
  for (const v of coldVariants) {
    const res = await simulateVisit({
      flags: v.flags,
      workload: stdWorkload,
      users: stdWorkload.users,
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
      tableReadyMs: CONFIG.fastTableReadyMs,
      knownActivity: v.flags.opt4,
    });
    coldARows.push({
      Variant: v.name,
      "All 8 Rows (t=0)": formatMs(res.allRowsFromNavMs),
      "All 8 Wait (>550ms)": formatMs(res.allRowsAfterTableMs),
      "Subs Done (t=0)": formatMs(res.submissionsDoneFromNavMs),
      "Subs Wait (>550ms)": formatMs(res.submissionsDoneAfterTableMs),
      "HTTP Reqs": `${res.totalRequests} (${res.submissionRequests}s+${res.profileRequests}p)`,
    });
  }
  printTable(
    "Cold-Start A: 31 Users (8 upsolvers, 39 pages) - Fast Table (table_ready=550ms)",
    coldARows
  );

  // Cold-Start B: 51 users (12 upsolvers, 63 pages), big ABC table (900ms)
  const coldBRows = [];
  for (const v of coldVariants) {
    const res = await simulateVisit({
      flags: v.flags,
      workload: largeWorkload,
      users: largeWorkload.users,
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
      tableReadyMs: CONFIG.tableReadyMs,
      knownActivity: v.flags.opt4,
    });
    coldBRows.push({
      Variant: v.name,
      "All 12 Rows (t=0)": formatMs(res.allRowsFromNavMs),
      "All 12 Wait (>900ms)": formatMs(res.allRowsAfterTableMs),
      "Subs Done (t=0)": formatMs(res.submissionsDoneFromNavMs),
      "Subs Wait (>900ms)": formatMs(res.submissionsDoneAfterTableMs),
      "HTTP Reqs": `${res.totalRequests} (${res.submissionRequests}s+${res.profileRequests}p)`,
    });
  }
  printTable(
    "Cold-Start B: 51 Users (12 upsolvers, 63 pages) - Big ABC Table (table_ready=900ms)",
    coldBRows
  );

  // Cold-Start C: Rate-Limit Burst Resilience (simulated 800ms 429 window during fetch)
  const rateLimitRows = [];
  const burstVariants = [
    {
      name: "Previous (conc=6, 1 fixed retry, no AIMD)",
      flags: { opt1: true, opt2: true, opt3: true, opt4: true, coldOpt2: false, coldOpt3: false },
    },
    {
      name: "Full Stack (conc=10, AIMD 3-retry + doc_start)",
      flags: { opt1: true, opt2: true, opt3: true, opt4: true, coldOpt2: true, coldOpt3: true },
    },
  ];
  for (const v of burstVariants) {
    const res = await simulateVisit({
      flags: v.flags,
      workload: stdWorkload,
      users: stdWorkload.users,
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
      tableReadyMs: CONFIG.tableReadyMs,
      knownActivity: true,
      rateLimitWindowMs: { start: 300, end: 1100 },
    });
    rateLimitRows.push({
      Variant: v.name,
      "Dropped Users": res.droppedUsers,
      "All 8 Rows (t=0)": formatMs(res.allRowsFromNavMs),
      "Subs Done (t=0)": formatMs(res.submissionsDoneFromNavMs),
      "429s Hit": res.rateLimitResponses,
      "End Conc Limit": res.finalConcurrencyLimit,
    });
  }
  printTable("Cold-Start C: 800ms HTTP 429 Burst Resilience (31 Users)", rateLimitRows);
}

main();
