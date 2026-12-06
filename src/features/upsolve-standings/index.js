import { computeSubmissionWatermark, mergeSubmissions } from "../../atcoder/client.js";
import { parseContestEndTimeFromDom } from "../../atcoder/parsers.js";
import { collectFavoriteUserGroups, isFavoritesOnlyActive } from "../../atcoder/standings-dom.js";
import {
  aggregateUserUpsolves,
  buildTargetUsers,
  prioritizeTargetUsers,
  sortUpsolveRows,
} from "./aggregate.js";
import {
  buildUpsolveUserRow,
  findUpsolveInsertionAnchor,
  removeUpsolveRows,
  syncHiddenNonParticipantRows,
} from "./row-renderer.js";

/**
 * Fire a speculative Wave-1 (`page=1`) prefetch at `document_start`, before the
 * standings HTML finishes parsing, using synchronously available `localStorage` state.
 * The main standings loader reuses these in-flight promises seamlessly once `endTimeMs` arrives.
 */
export function startDocumentStartPrefetch({
  contestId,
  isVirtualStandings,
  client,
  isPageReload = false,
}) {
  if (isVirtualStandings || !contestId || !client?.prefetchContestWave1) return [];

  const storedFavOnly = client.readStoredAtCoderFavOnly?.();
  const favOnlyExpected =
    typeof storedFavOnly === "boolean" ? storedFavOnly : client.readLastFavOnly?.() === true;
  if (!favOnlyExpected) return [];

  const favorites = client.readStoredFavorites?.() || [];
  const lastUser = client.readLastUser?.() || null;
  const targetUsers = buildTargetUsers(favorites, lastUser);
  if (targetUsers.length === 0) return [];

  const { entries } = client.readContestUserUpsolvesCache(contestId, targetUsers, {
    forceStale: isPageReload,
  });
  const uncachedOrStale = targetUsers.filter((u) => !entries.get(u.toLowerCase())?.isFresh);
  if (uncachedOrStale.length === 0) return [];

  const cachedActiveUsers = new Set();
  for (const [key, entry] of entries.entries()) {
    if (entry.submissions.length > 0) {
      cachedActiveUsers.add(key);
    }
  }

  const prioritized = prioritizeTargetUsers(uncachedOrStale, {
    currentUser: lastUser,
    cachedActiveUsers,
    activityStats: client.readUpsolveActivity?.(),
  });

  return client.prefetchContestWave1(contestId, prioritized);
}

/**
 * Orchestrates the continuous upsolved friends rows on finished AtCoder standings pages.
 * Fetches at most once per page load (static across alt-tab / Vue updates; reloads fetch fresh).
 */
export function createUpsolveStandingsFeature({
  contestId,
  isVirtualStandings,
  pageContext,
  client,
  harvester,
  scheduleRender,
}) {
  let upsolveRows = [];
  let activeLoads = 0;
  let hasHarvestedTable = false;
  let latestTaskScreenNames = [];
  const profileRequested = new Set();
  const startedUsersThisPage = new Set();
  const userSubmissionsByKey = new Map();

  function getContestEndTimeMs() {
    return (
      pageContext.get().endTimeMs ||
      (typeof document !== "undefined" ? parseContestEndTimeFromDom(document) : null)
    );
  }

  function isEarlyFavOnlyExpected(ctx) {
    if (typeof ctx.vueFavOnly === "boolean") return ctx.vueFavOnly;
    if (typeof ctx.storedFavOnly === "boolean") return ctx.storedFavOnly;
    return client.readLastFavOnly?.() === true;
  }

  function rebuildUpsolveRows(endTimeMs) {
    const allowedTasks = latestTaskScreenNames.length > 0 ? new Set(latestTaskScreenNames) : null;
    const aggregated = [];
    for (const entry of userSubmissionsByKey.values()) {
      const item = aggregateUserUpsolves(
        entry.username,
        entry.submissions,
        endTimeMs,
        allowedTasks
      );
      if (item?.hasAnyActivity) {
        aggregated.push(item);
      }
    }
    upsolveRows = sortUpsolveRows(aggregated);
  }

  function hydrateMissingProfiles(rows, { allowNetwork = true } = {}) {
    const toFetch = [];
    let appliedCached = false;

    for (const row of rows) {
      const key = row.username.toLowerCase();
      const meta = harvester.getUserMeta(row.username);
      const hasNativeDecorations = Boolean(meta?.prefixNodes?.length > 0 && meta?.ratingClass);
      const hasProfileDecorations = Boolean(meta?.ratingClass && (meta?.flagSrc || meta?.iconSrc));
      if (hasNativeDecorations || hasProfileDecorations) continue;

      if (profileRequested.has(key)) continue;

      const cached = client.readCachedUserProfile(row.username);
      if (cached) {
        profileRequested.add(key);
        harvester.mergeUserMeta(row.username, cached);
        appliedCached = true;
        continue;
      }

      if (!allowNetwork) continue;
      profileRequested.add(key);
      toFetch.push(row.username);
    }

    if (appliedCached) {
      scheduleRender();
    }

    if (toFetch.length > 0) {
      client.fetchUserProfiles(toFetch, {
        onProfileFetched(username, profile) {
          harvester.mergeUserMeta(username, profile);
          scheduleRender();
        },
      });
    }
  }

  function render({ tbody, totalCols, taskScreenNames }) {
    hasHarvestedTable = true;
    removeUpsolveRows(tbody);

    const endTimeMs = getContestEndTimeMs();
    if (taskScreenNames.length > 0 && latestTaskScreenNames.length === 0) {
      latestTaskScreenNames = taskScreenNames;
      if (endTimeMs && userSubmissionsByKey.size > 0) {
        rebuildUpsolveRows(endTimeMs);
      }
    }

    const contestEnded = Boolean(endTimeMs && Date.now() > endTimeMs);
    const favOnly = isFavoritesOnlyActive(tbody, pageContext.get().vueFavOnly);
    client.writeLastFavOnly?.(favOnly);

    if (isVirtualStandings || !contestEnded || !favOnly || upsolveRows.length === 0) {
      syncHiddenNonParticipantRows(tbody, new Set());
      return;
    }

    if (activeLoads === 0) {
      hydrateMissingProfiles(upsolveRows, { allowNetwork: true });
    }

    const upsolvedUsers = new Set(upsolveRows.map((r) => r.username.toLowerCase()));
    syncHiddenNonParticipantRows(tbody, upsolvedUsers);

    const anchor = findUpsolveInsertionAnchor(tbody);
    const currentUserScreenName = pageContext.get().userScreenName;
    const fragment = document.createDocumentFragment();

    for (const row of upsolveRows) {
      fragment.appendChild(
        buildUpsolveUserRow(row, {
          contestId,
          totalCols,
          taskScreenNames,
          currentUserScreenName,
          harvester,
        })
      );
    }

    if (anchor) {
      tbody.insertBefore(fragment, anchor);
    } else {
      tbody.appendChild(fragment);
    }
  }

  async function maybeStartLoad({ tbody = null, taskScreenNames = [] } = {}) {
    if (isVirtualStandings) return;
    if (!pageContext.isReady()) return;

    if (taskScreenNames.length > 0) {
      latestTaskScreenNames = taskScreenNames;
    }

    const ctx = pageContext.get();
    if (ctx.userScreenName) {
      client.writeLastUser?.(ctx.userScreenName);
    }
    let favOnly = false;
    if (tbody) {
      hasHarvestedTable = true;
      favOnly = isFavoritesOnlyActive(tbody, ctx.vueFavOnly);
      client.writeLastFavOnly?.(favOnly);
    } else {
      favOnly = isEarlyFavOnlyExpected(ctx);
    }
    if (!favOnly) return;

    const endTimeMs = getContestEndTimeMs();
    if (!endTimeMs || Date.now() <= endTimeMs) return;

    const { participants, nonParticipants } = tbody
      ? collectFavoriteUserGroups(tbody)
      : { participants: [], nonParticipants: [] };
    const targetUsers = buildTargetUsers(
      [...participants, ...ctx.favorites, ...nonParticipants],
      ctx.userScreenName
    );
    const newTargetUsers = targetUsers.filter((u) => !startedUsersThisPage.has(u.toLowerCase()));
    if (newTargetUsers.length === 0) {
      if (hasHarvestedTable && activeLoads === 0 && upsolveRows.length > 0) {
        hydrateMissingProfiles(upsolveRows, { allowNetwork: true });
      }
      return;
    }

    for (const u of newTargetUsers) {
      startedUsersThisPage.add(u.toLowerCase());
    }

    const forceStale = pageContext.isPageReload();
    const { entries } = client.readContestUserUpsolvesCache(contestId, newTargetUsers, {
      forceStale,
    });

    for (const [key, entry] of entries.entries()) {
      userSubmissionsByKey.set(key, {
        username: entry.username,
        submissions: entry.submissions,
        userRatingClass: entry.userRatingClass,
      });
      if (entry.userRatingClass) {
        harvester.mergeUserMeta(entry.username, { ratingClass: entry.userRatingClass });
      }
    }

    const uncachedOrStale = newTargetUsers.filter((u) => !entries.get(u.toLowerCase())?.isFresh);

    if (entries.size > 0) {
      rebuildUpsolveRows(endTimeMs);
      if (upsolveRows.length > 0) {
        hydrateMissingProfiles(upsolveRows, {
          allowNetwork: hasHarvestedTable && uncachedOrStale.length === 0 && activeLoads === 0,
        });
        scheduleRender();
      }
    }

    if (uncachedOrStale.length === 0) {
      return;
    }

    const activeBeforeFetch = new Set(upsolveRows.map((r) => r.username.toLowerCase()));
    const usersToFetch = prioritizeTargetUsers(uncachedOrStale, {
      currentUser: ctx.userScreenName,
      cachedActiveUsers: activeBeforeFetch,
      activityStats: client.readUpsolveActivity(),
    });

    activeLoads += 1;

    try {
      await client.fetchContestOutOfContestSubmissions(contestId, usersToFetch, endTimeMs, {
        getUserWatermark(username) {
          const cached = userSubmissionsByKey.get(username.toLowerCase());
          if (!cached || cached.submissions.length === 0) return null;
          return computeSubmissionWatermark(cached.submissions);
        },
        onUserFetched(username, { submissions, userRatingClass, incremental }) {
          const key = username.toLowerCase();
          const prevEntry = userSubmissionsByKey.get(key);
          const mergedSubmissions =
            incremental && prevEntry
              ? mergeSubmissions(submissions, prevEntry.submissions)
              : submissions;
          const effectiveRatingClass = userRatingClass || prevEntry?.userRatingClass || null;
          userSubmissionsByKey.set(key, {
            username,
            submissions: mergedSubmissions,
            userRatingClass: effectiveRatingClass,
          });
          client.writeContestUserUpsolveCache(contestId, username, {
            submissions: mergedSubmissions,
            userRatingClass: effectiveRatingClass,
          });

          if (effectiveRatingClass) {
            harvester.mergeUserMeta(username, { ratingClass: effectiveRatingClass });
          }

          const allowedTasks =
            latestTaskScreenNames.length > 0 ? new Set(latestTaskScreenNames) : null;
          const item = aggregateUserUpsolves(username, mergedSubmissions, endTimeMs, allowedTasks);
          const isActive = Boolean(item?.hasAnyActivity);
          if (isActive) {
            client.recordUpsolveActivity(username, contestId, true);
          }
          if (isActive || activeBeforeFetch.has(key)) {
            rebuildUpsolveRows(endTimeMs);
            if (isActive) {
              activeBeforeFetch.add(key);
              hydrateMissingProfiles([item], { allowNetwork: false });
            } else {
              activeBeforeFetch.delete(key);
            }
            scheduleRender();
          }
        },
      });

      rebuildUpsolveRows(endTimeMs);
    } finally {
      activeLoads -= 1;
      if (hasHarvestedTable && activeLoads === 0 && upsolveRows.length > 0) {
        hydrateMissingProfiles(upsolveRows, { allowNetwork: true });
      }
      scheduleRender();
    }
  }

  return { render, maybeStartLoad };
}
