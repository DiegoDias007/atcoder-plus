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

/**
 * Deterministic discrete-event simulator + benchmark for AtCoder Plus standings fetching.
 * Exercises the real `createAtCoderClient`, `computeSubmissionWatermark`, `mergeSubmissions`,
 * `prioritizeTargetUsers`, and `aggregateUserUpsolves` implementations against a modeled
 * AtCoder origin (6 concurrent sockets, 140ms/submission page, 110ms/profile page,
 * document_end at 150ms, Vue standings table ready at 900ms).
 */

const CONFIG = {
  documentEndMs: 150,
  tableReadyMs: 900,
  subPageLatencyMs: 140,
  profileLatencyMs: 110,
  originSocketLimit: 6,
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
 * and reflect real concurrency/socket contention without wall-clock noise.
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
      // Yield microtasks so chained promises enqueue before advancing time
      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
      }
    }
  }

  return {
    now: () => now,
    setNow: (t) => {
      now = t;
    },
    wait,
    drain,
  };
}

/**
 * Build a realistic 31-user AtCoder friend list (current user + 30 favorites):
 * - 8 active upsolvers spread across the list (positions 0, 6, 11, 15, 19, 23, 27, 30)
 * - 3 heavy upsolvers (3 pages), 2 medium (2 pages), 3 light (1 page), 23 non-upsolvers (1 page)
 * - 4 upsolvers are non-participants whose profiles are not in the standings DOM
 */
function buildWorkload() {
  const endTime = CONFIG.contestEndTimeMs;
  const users = ["DiegoDias007"];
  for (let i = 1; i <= 30; i++) {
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
 * Simulated AtCoder origin with a 6-socket concurrent connection pool.
 */
function createOriginServer(clock, userPages) {
  let activeSockets = 0;
  const waitQueue = [];
  let submissionRequests = 0;
  let profileRequests = 0;

  async function acquireSocket() {
    if (activeSockets < CONFIG.originSocketLimit) {
      activeSockets++;
      return;
    }
    await new Promise((resolve) => waitQueue.push(resolve));
    activeSockets++;
  }

  function releaseSocket() {
    activeSockets--;
    if (waitQueue.length > 0) {
      const next = waitQueue.shift();
      next();
    }
  }

  async function fetchImpl(url) {
    await acquireSocket();
    try {
      if (url.startsWith("/users/")) {
        profileRequests++;
        await clock.wait(CONFIG.profileLatencyMs);
        return { ok: true, status: 200, text: async () => url };
      }

      submissionRequests++;
      await clock.wait(CONFIG.subPageLatencyMs);
      return { ok: true, status: 200, text: async () => url };
    } finally {
      releaseSocket();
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
      totalRequests: submissionRequests + profileRequests,
    }),
  };
}

/**
 * Simulate one standings visit under a given combination of options:
 * - opt1: persistent per-user localStorage cache + SWR (vs sessionStorage whole-contest cache)
 * - opt2: early start at document_end=150ms (vs waiting for tableReady=900ms)
 * - opt3: incremental delta pagination using per-user watermarks
 * - opt4: prioritize active upsolvers + defer uncached profile fetches until submissions finish
 */
async function simulateVisit({
  flags,
  workload,
  users,
  localStorage,
  sessionStorage,
  isReload = false,
  isExpired = false,
  newSubmissionUsers = [],
  knownActivity = false,
}) {
  const { opt1, opt2, opt3, opt4 } = flags;

  // Clone pages and optionally prepend 1 new submission for specified users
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

  const clock = createVirtualClock();
  const origin = createOriginServer(clock, pagesCopy);
  const nowBase = isExpired ? 2_000_000_000 : 1_000_000_000;

  const client = createAtCoderClient({
    fetchImpl: origin.fetchImpl,
    parseHtml: (h) => h,
    parseSubmissions: origin.parseSubmissions,
    parseUserProfile: origin.parseUserProfile,
    localStorageImpl: localStorage,
    sessionStorageImpl: sessionStorage,
    nowImpl: () => nowBase + clock.now(),
    upsolveCacheTtlMs: 5 * 60 * 1000,
  });

  if (knownActivity) {
    for (const u of workload.upsolvers) {
      client.recordUpsolveActivity(u, "abc398", true);
      client.recordUpsolveActivity(u, "abc399", true);
    }
  }

  const startAtMs = opt2 ? CONFIG.documentEndMs : CONFIG.tableReadyMs;
  const visibleUpsolvers = new Set();
  const userSubs = new Map();
  const requestedProfiles = new Set();

  let firstRowAtMs = null;
  let allRowsAtMs = null;
  let submissionsDoneAtMs = null;
  let allDoneAtMs = null;

  const expectedUpsolverCount = users.filter((u) => workload.upsolvers.has(u)).length;

  function recordRender() {
    const paintedAt = Math.max(clock.now(), CONFIG.tableReadyMs);
    if (visibleUpsolvers.size > 0 && firstRowAtMs == null) {
      firstRowAtMs = paintedAt;
    }
    if (visibleUpsolvers.size >= expectedUpsolverCount && allRowsAtMs == null) {
      allRowsAtMs = paintedAt;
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
    await clock.wait(startAtMs);

    // Cache lookup phase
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
      // Baseline legacy sessionStorage whole-contest blob keyed by full sorted users list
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
      // If Opt 3 is tested in isolation (without Opt 1 SWR), still allow reading stored watermarks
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
      submissionsDoneAtMs = Math.max(clock.now(), CONFIG.tableReadyMs);
      allDoneAtMs = submissionsDoneAtMs;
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

    submissionsDoneAtMs = Math.max(clock.now(), CONFIG.tableReadyMs);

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
      // Wait for table harvest if early-start finished before tableReadyMs
      if (clock.now() < CONFIG.tableReadyMs) {
        await clock.wait(CONFIG.tableReadyMs - clock.now());
      }
      await hydrateProfiles([...visibleUpsolvers], { immediate: false });
    } else {
      await Promise.all(inFlightProfilePromises);
    }

    allDoneAtMs = Math.max(clock.now(), CONFIG.tableReadyMs);
  })();

  await clock.drain();
  await runPromise;

  const stats = origin.getStats();
  const afterTable = (t) => (t == null ? null : Math.max(0, t - CONFIG.tableReadyMs));

  return {
    firstRowAfterTableMs: afterTable(firstRowAtMs),
    allRowsAfterTableMs: afterTable(allRowsAtMs),
    submissionsDoneAfterTableMs: afterTable(submissionsDoneAtMs),
    allDoneAfterTableMs: afterTable(allDoneAtMs),
    submissionRequests: stats.submissionRequests,
    profileRequests: stats.profileRequests,
    totalRequests: stats.totalRequests,
  };
}

async function seedPriorVisit(flags, workload, localStorage, sessionStorage) {
  await simulateVisit({
    flags,
    workload,
    users: workload.users,
    localStorage,
    sessionStorage,
    knownActivity: flags.opt4,
  });
}

function formatMs(ms) {
  return `${ms}ms`;
}

function printTable(title, rows) {
  console.log(`\n=== ${title} ===`);
  console.table(rows);
}

async function main() {
  const workload = buildWorkload();
  const variants = [
    { name: "Baseline", flags: { opt1: false, opt2: false, opt3: false, opt4: false } },
    {
      name: "Opt 1 only (SWR + localStorage)",
      flags: { opt1: true, opt2: false, opt3: false, opt4: false },
    },
    {
      name: "Opt 2 only (Early document_end)",
      flags: { opt1: false, opt2: true, opt3: false, opt4: false },
    },
    {
      name: "Opt 3 only (Delta pagination)",
      flags: { opt1: false, opt2: false, opt3: true, opt4: false },
    },
    {
      name: "Opt 4 only (Priority + Defer)",
      flags: { opt1: false, opt2: false, opt3: false, opt4: true },
    },
    { name: "All (1 + 2 + 3 + 4)", flags: { opt1: true, opt2: true, opt3: true, opt4: true } },
  ];

  console.log("AtCoder Plus Standings Fetch Benchmark");
  console.log(
    "Model: 31 users (8 upsolvers: 3x3p, 2x2p, 3x1p; 23 non-upsolvers: 1p; 4 non-participant profiles)"
  );
  console.log(
    `Timing: document_end=${CONFIG.documentEndMs}ms, table_ready=${CONFIG.tableReadyMs}ms, sub_page=${CONFIG.subPageLatencyMs}ms, profile=${CONFIG.profileLatencyMs}ms, sockets=${CONFIG.originSocketLimit}`
  );
  console.log(
    "All latencies below are measured AFTER the standings table becomes visible (0ms = instant).\n"
  );

  // Scenario 1: Cold First Visit (prior contest activity exists for Opt 4)
  const coldRows = [];
  for (const v of variants) {
    const res = await simulateVisit({
      flags: v.flags,
      workload,
      users: workload.users,
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
      knownActivity: v.flags.opt4,
    });
    coldRows.push({
      Variant: v.name,
      "First Row": formatMs(res.firstRowAfterTableMs),
      "All 8 Rows": formatMs(res.allRowsAfterTableMs),
      "Subs Done": formatMs(res.submissionsDoneAfterTableMs),
      "HTTP Reqs": `${res.totalRequests} (${res.submissionRequests}s+${res.profileRequests}p)`,
    });
  }
  printTable("Scenario 1: Cold First Visit (new contest)", coldRows);

  // Scenario 2: Revisit in New Tab within 5-min TTL (sessionStorage is empty; localStorage persists)
  const newTabRows = [];
  for (const v of variants) {
    const local = createMemoryStorage();
    const firstSession = createMemoryStorage();
    await seedPriorVisit(v.flags, workload, local, firstSession);

    const res = await simulateVisit({
      flags: v.flags,
      workload,
      users: workload.users,
      localStorage: local,
      sessionStorage: createMemoryStorage(), // New tab has fresh sessionStorage
      knownActivity: v.flags.opt4,
    });
    newTabRows.push({
      Variant: v.name,
      "First Row": formatMs(res.firstRowAfterTableMs),
      "All 8 Rows": formatMs(res.allRowsAfterTableMs),
      "Subs Done": formatMs(res.submissionsDoneAfterTableMs),
      "HTTP Reqs": `${res.totalRequests} (${res.submissionRequests}s+${res.profileRequests}p)`,
    });
  }
  printTable("Scenario 2: Revisit in New Tab (within 5-min TTL)", newTabRows);

  // Scenario 3: Page Reload (F5) / Expired Cache with 2 new submissions
  const reloadRows = [];
  for (const v of variants) {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    await seedPriorVisit(v.flags, workload, local, session);

    const res = await simulateVisit({
      flags: v.flags,
      workload,
      users: workload.users,
      localStorage: local,
      sessionStorage: session,
      isReload: true,
      newSubmissionUsers: ["friend_06", "friend_27"],
      knownActivity: v.flags.opt4,
    });
    reloadRows.push({
      Variant: v.name,
      "Initial Paint": formatMs(res.allRowsAfterTableMs),
      "Fresh Sync": formatMs(res.submissionsDoneAfterTableMs),
      "HTTP Reqs": `${res.totalRequests} (${res.submissionRequests}s+${res.profileRequests}p)`,
    });
  }
  printTable("Scenario 3: Page Reload (F5) / Expired Cache (2 new subs)", reloadRows);

  // Scenario 4: Add 1 New Favorite Friend within 5-min TTL (same tab)
  const addFavRows = [];
  const extendedUsers = [...workload.users, "new_friend_31"];
  workload.userPages.set("new_friend_31", [[]]);
  for (const v of variants) {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    await seedPriorVisit(v.flags, workload, local, session);

    const res = await simulateVisit({
      flags: v.flags,
      workload,
      users: extendedUsers,
      localStorage: local,
      sessionStorage: session,
      knownActivity: v.flags.opt4,
    });
    addFavRows.push({
      Variant: v.name,
      "Existing 8 Rows": formatMs(res.allRowsAfterTableMs),
      "Sync Done": formatMs(res.submissionsDoneAfterTableMs),
      "HTTP Reqs": `${res.totalRequests} (${res.submissionRequests}s+${res.profileRequests}p)`,
    });
  }
  printTable("Scenario 4: Add 1 New Favorite Friend (within 5-min TTL)", addFavRows);
}

main();
