import { computeSubmissionWatermark, mergeSubmissions } from "../../atcoder/client.js";
import { parseContestEndTimeFromDom } from "../../atcoder/parsers.js";
import { collectFavoriteUserGroups, isFavoritesOnlyActive } from "../../atcoder/standings-dom.js";
import { aggregateUserUpsolves, buildTargetUsers, sortUpsolveRows } from "./aggregate.js";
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

  function hydrateMissingProfiles(rows) {
    for (const row of rows) {
      const key = row.username.toLowerCase();
      const meta = harvester.getUserMeta(row.username);
      const hasNativeDecorations = Boolean(meta?.prefixNodes?.length > 0 && meta?.ratingClass);
      const hasProfileDecorations = Boolean(meta?.ratingClass && (meta?.flagSrc || meta?.iconSrc));
      if (hasNativeDecorations || hasProfileDecorations) continue;

      if (profileRequested.has(key)) continue;
      profileRequested.add(key);

      const cached = client.readCachedUserProfile(row.username);
      if (cached) {
        harvester.mergeUserMeta(row.username, cached);
        scheduleRender();
        continue;
      }

      client.fetchUserProfile(row.username).then((profile) => {
        if (!profile) return;
        harvester.mergeUserMeta(row.username, profile);
        scheduleRender();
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

    if (entries.size > 0) {
      rebuildUpsolveRows(endTimeMs, taskScreenNames);
      if (upsolveRows.length > 0) {
        hydrateMissingProfiles(upsolveRows);
        scheduleRender();
      }
    }

    const usersToFetch = targetUsers.filter((u) => !entries.get(u.toLowerCase())?.isFresh);
    if (usersToFetch.length === 0) {
      return;
    }

    loading = true;
    const activeBeforeFetch = new Set(upsolveRows.map((r) => r.username.toLowerCase()));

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
          if (isActive || activeBeforeFetch.has(key)) {
            rebuildUpsolveRows(endTimeMs, taskScreenNames);
            if (isActive) {
              activeBeforeFetch.add(key);
              hydrateMissingProfiles([item]);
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
      scheduleRender();
    }
  }

  return { render, maybeStartLoad };
}
