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
  let loading = false;
  let hasFetchedThisPage = false;
  let bypassCacheOnce = pageContext.isPageReload();
  const profileRequested = new Set();
  const userSubmissionsByKey = new Map();

  function getContestEndTimeMs() {
    return pageContext.get().endTimeMs || parseContestEndTimeFromDom(document);
  }

  function rebuildUpsolveRows(endTimeMs, taskScreenNames) {
    const allowedTasks = taskScreenNames.length > 0 ? new Set(taskScreenNames) : null;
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
    removeUpsolveRows(tbody);

    const endTimeMs = getContestEndTimeMs();
    const contestEnded = Boolean(endTimeMs && Date.now() > endTimeMs);
    const favOnly = isFavoritesOnlyActive(tbody, pageContext.get().vueFavOnly);

    if (isVirtualStandings || !contestEnded || !favOnly || upsolveRows.length === 0) {
      syncHiddenNonParticipantRows(tbody, new Set());
      return;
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

  async function maybeStartLoad({ tbody, taskScreenNames }) {
    if (isVirtualStandings || hasFetchedThisPage || loading) return;
    if (!pageContext.isReady()) return;

    const ctx = pageContext.get();
    if (!isFavoritesOnlyActive(tbody, ctx.vueFavOnly)) return;

    const endTimeMs = getContestEndTimeMs();
    if (!endTimeMs || Date.now() <= endTimeMs) return;

    const { participants, nonParticipants } = collectFavoriteUserGroups(tbody);
    const targetUsers = buildTargetUsers(
      [...participants, ...ctx.favorites, ...nonParticipants],
      ctx.userScreenName
    );
    if (targetUsers.length === 0) return;

    hasFetchedThisPage = true;

    const shouldBypassCache = bypassCacheOnce;
    bypassCacheOnce = false;

    const { entries } = client.readContestUserUpsolvesCache(contestId, targetUsers, {
      forceStale: shouldBypassCache,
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

    const uncachedOrStale = targetUsers.filter((u) => !entries.get(u.toLowerCase())?.isFresh);

    if (entries.size > 0) {
      rebuildUpsolveRows(endTimeMs, taskScreenNames);
      if (upsolveRows.length > 0) {
        // Apply cached profiles immediately; only trigger network profile fetches now if no submissions need fetching
        hydrateMissingProfiles(upsolveRows, { allowNetwork: uncachedOrStale.length === 0 });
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

    loading = true;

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

          const allowedTasks = taskScreenNames.length > 0 ? new Set(taskScreenNames) : null;
          const item = aggregateUserUpsolves(username, mergedSubmissions, endTimeMs, allowedTasks);
          const isActive = Boolean(item?.hasAnyActivity);
          if (isActive) {
            client.recordUpsolveActivity(username, contestId, true);
          }
          if (isActive || activeBeforeFetch.has(key)) {
            rebuildUpsolveRows(endTimeMs, taskScreenNames);
            if (isActive) {
              activeBeforeFetch.add(key);
              // Only hydrate synchronously from localStorage while submission fetches are in flight
              hydrateMissingProfiles([item], { allowNetwork: false });
            } else {
              activeBeforeFetch.delete(key);
            }
            scheduleRender();
          }
        },
      });

      rebuildUpsolveRows(endTimeMs, taskScreenNames);
    } finally {
      loading = false;
      hydrateMissingProfiles(upsolveRows, { allowNetwork: true });
      scheduleRender();
    }
  }

  return { render, maybeStartLoad };
}
