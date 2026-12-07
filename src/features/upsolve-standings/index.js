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

export function createUpsolveStandingsFeature({
  contestId,
  isVirtualStandings,
  pageContext,
  client,
  harvester,
  scheduleRender,
}) {
  let upsolveRows = [];
  let rowsVersion = 0;
  let lastRenderSig = null;
  let activeLoads = 0;
  let latestTaskScreenNames = [];
  let allowedTaskSet = null;
  const profileRequested = new Set();
  const startedUsersThisPage = new Set();
  const userSubmissionsByKey = new Map();
  const aggregatedByKey = new Map();

  const getContestEndTimeMs = () =>
    pageContext.get().endTimeMs ||
    (typeof document !== "undefined" ? parseContestEndTimeFromDom(document) : null);

  function refreshSortedRows() {
    upsolveRows = sortUpsolveRows(Array.from(aggregatedByKey.values()));
    rowsVersion++;
  }

  function updateUserAggregation(key, username, submissions, endTimeMs) {
    const item = aggregateUserUpsolves(username, submissions, endTimeMs, allowedTaskSet);
    if (item.hasAnyActivity) aggregatedByKey.set(key, item);
    else aggregatedByKey.delete(key);
    return item;
  }

  function rebuildAllAggregations(endTimeMs) {
    aggregatedByKey.clear();
    for (const [key, entry] of userSubmissionsByKey.entries()) {
      const item = aggregateUserUpsolves(
        entry.username,
        entry.submissions,
        endTimeMs,
        allowedTaskSet
      );
      if (item.hasAnyActivity) aggregatedByKey.set(key, item);
    }
    refreshSortedRows();
  }

  function hydrateMissingProfiles(rows, { allowNetwork = true } = {}) {
    const toFetch = [];
    let appliedCached = false;
    for (const row of rows) {
      const key = row.username.toLowerCase();
      const meta = harvester.getUserMeta(row.username);
      if (meta?.harvestedFromParticipant || (meta?.ratingClass && (meta?.flagSrc || meta?.iconSrc)))
        continue;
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

    if (appliedCached) scheduleRender();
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
    const endTimeMs = getContestEndTimeMs();
    if (taskScreenNames.length > 0 && latestTaskScreenNames.length === 0) {
      latestTaskScreenNames = taskScreenNames;
      allowedTaskSet = new Set(taskScreenNames);
      if (endTimeMs && userSubmissionsByKey.size > 0) rebuildAllAggregations(endTimeMs);
    }

    const contestEnded = Boolean(endTimeMs && Date.now() > endTimeMs);
    const favOnly = isFavoritesOnlyActive(tbody, pageContext.get().vueFavOnly);

    if (isVirtualStandings || !contestEnded || !favOnly || upsolveRows.length === 0) {
      removeUpsolveRows(tbody);
      syncHiddenNonParticipantRows(tbody, new Set());
      lastRenderSig = null;
      return;
    }

    if (activeLoads === 0) hydrateMissingProfiles(upsolveRows, { allowNetwork: true });

    const upsolvedUsers = new Set(upsolveRows.map((r) => r.username.toLowerCase()));
    syncHiddenNonParticipantRows(tbody, upsolvedUsers);

    const anchor = findUpsolveInsertionAnchor(tbody);
    const metaVersion = harvester.getVersion?.() ?? 0;
    const sig = `${rowsVersion}:${metaVersion}:${totalCols}:${taskScreenNames.length}`;
    const existing = tbody.querySelectorAll('tr[data-au-upsolve="true"]');
    if (sig === lastRenderSig && existing.length === upsolveRows.length) {
      const lastInjected = existing[existing.length - 1];
      if (!anchor || lastInjected?.nextElementSibling === anchor) return;
    }

    removeUpsolveRows(tbody);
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
    if (anchor) tbody.insertBefore(fragment, anchor);
    else tbody.appendChild(fragment);
    lastRenderSig = sig;
  }

  async function maybeStartLoad({ tbody = null, taskScreenNames = [] } = {}) {
    if (isVirtualStandings || !tbody || !pageContext.isReady()) return;
    if (taskScreenNames.length > 0 && latestTaskScreenNames.length === 0) {
      latestTaskScreenNames = taskScreenNames;
      allowedTaskSet = new Set(taskScreenNames);
    }

    const ctx = pageContext.get();
    if (!isFavoritesOnlyActive(tbody, ctx.vueFavOnly)) return;
    const endTimeMs = getContestEndTimeMs();
    if (!endTimeMs || Date.now() <= endTimeMs) return;

    const { participants, nonParticipants } = collectFavoriteUserGroups(tbody);
    const targetUsers = buildTargetUsers(
      [...participants, ...ctx.favorites, ...nonParticipants],
      ctx.userScreenName
    );
    const newTargetUsers = targetUsers.filter((u) => !startedUsersThisPage.has(u.toLowerCase()));
    if (newTargetUsers.length === 0) {
      if (activeLoads === 0 && upsolveRows.length > 0)
        hydrateMissingProfiles(upsolveRows, { allowNetwork: true });
      return;
    }
    for (const u of newTargetUsers) startedUsersThisPage.add(u.toLowerCase());

    const { entries } = client.readContestUserUpsolvesCache(contestId, newTargetUsers, {
      forceStale: pageContext.isPageReload(),
      endTimeMs,
    });
    for (const [key, entry] of entries.entries()) {
      userSubmissionsByKey.set(key, {
        username: entry.username,
        submissions: entry.submissions,
        userRatingClass: entry.userRatingClass,
      });
      if (entry.userRatingClass)
        harvester.mergeUserMeta(entry.username, { ratingClass: entry.userRatingClass });
      updateUserAggregation(key, entry.username, entry.submissions, endTimeMs);
    }

    const uncachedOrStale = newTargetUsers.filter((u) => !entries.get(u.toLowerCase())?.isFresh);
    if (entries.size > 0) {
      refreshSortedRows();
      if (upsolveRows.length > 0) {
        hydrateMissingProfiles(upsolveRows, {
          allowNetwork: uncachedOrStale.length === 0 && activeLoads === 0,
        });
        scheduleRender();
      }
    }
    if (uncachedOrStale.length === 0) return;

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
          return cached?.submissions?.length > 0
            ? computeSubmissionWatermark(cached.submissions)
            : null;
        },
        onUserFetched(username, { submissions, userRatingClass, incremental }) {
          const key = username.toLowerCase();
          const prev = userSubmissionsByKey.get(key);
          const merged =
            incremental && prev ? mergeSubmissions(submissions, prev.submissions) : submissions;
          const rating = userRatingClass || prev?.userRatingClass || null;
          userSubmissionsByKey.set(key, { username, submissions: merged, userRatingClass: rating });
          client.writeContestUserUpsolveCache(
            contestId,
            username,
            { submissions: merged, userRatingClass: rating },
            { deferPersist: true }
          );
          if (rating) harvester.mergeUserMeta(username, { ratingClass: rating });

          const item = updateUserAggregation(key, username, merged, endTimeMs);
          if (item.hasAnyActivity)
            client.recordUpsolveActivity(username, contestId, true, { deferPersist: true });
          if (item.hasAnyActivity || activeBeforeFetch.has(key)) {
            refreshSortedRows();
            if (item.hasAnyActivity) {
              activeBeforeFetch.add(key);
              hydrateMissingProfiles([item], { allowNetwork: false });
            } else {
              activeBeforeFetch.delete(key);
            }
            scheduleRender();
          }
        },
      });
      refreshSortedRows();
    } finally {
      client.flushContestCache?.(contestId);
      activeLoads -= 1;
      if (activeLoads === 0 && upsolveRows.length > 0)
        hydrateMissingProfiles(upsolveRows, { allowNetwork: true });
      scheduleRender();
    }
  }

  return { render, maybeStartLoad };
}
