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

  function getContestEndTimeMs() {
    return pageContext.get().endTimeMs || parseContestEndTimeFromDom(document);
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

    if (!shouldBypassCache) {
      const cached = client.readContestUpsolvesCache(contestId, targetUsers);
      if (cached) {
        upsolveRows = cached;
        scheduleRender();
        hydrateMissingProfiles(upsolveRows);
        return;
      }
    }

    loading = true;
    const allowedTasks = taskScreenNames.length > 0 ? new Set(taskScreenNames) : null;
    const aggregated = [];

    try {
      await client.fetchContestOutOfContestSubmissions(contestId, targetUsers, endTimeMs, {
        onUserFetched(username, { submissions, userRatingClass }) {
          if (userRatingClass) {
            harvester.mergeUserMeta(username, { ratingClass: userRatingClass });
          }
          const item = aggregateUserUpsolves(username, submissions, endTimeMs, allowedTasks);
          if (item?.hasAnyActivity) {
            aggregated.push(item);
            upsolveRows = sortUpsolveRows(aggregated);
            hydrateMissingProfiles([item]);
            scheduleRender();
          }
        },
      });

      upsolveRows = sortUpsolveRows(aggregated);
      client.writeContestUpsolvesCache(contestId, targetUsers, upsolveRows);
    } finally {
      loading = false;
      scheduleRender();
    }
  }

  return { render, maybeStartLoad };
}
