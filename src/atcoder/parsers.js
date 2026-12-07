const PENDING_VERDICTS = new Set(["WJ", "WR", ""]);
const JUDGING_PROGRESS_RE = /^\d+\/\d+$/;

/**
 * Return true when an AtCoder verdict is still pending or mid-judging
 * (e.g. `WJ`, `WR`, empty string, or judging progress like `12/45`).
 */
export function isPendingVerdict(status) {
  const text = typeof status === "string" ? status.trim() : "";
  return PENDING_VERDICTS.has(text) || JUDGING_PROGRESS_RE.test(text);
}

/**
 * Parse an AtCoder timestamp string such as:
 *   "2026-04-12 22:45:10+0900"
 *   "2026-04-12 22:45:10+09:00"
 *   "2026-04-12T22:45:10Z"
 * Returns epoch milliseconds, or null if invalid.
 */
export function parseAtCoderTimestamp(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Extract the task screen name from a task href like:
 *   "/contests/abc400/tasks/abc400_d"
 */
export function extractTaskScreenName(href) {
  if (typeof href !== "string") return null;
  const match = href.match(/\/tasks\/([^/?#]+)/);
  return match ? match[1] : null;
}

/**
 * Extract the numeric submission ID from a submission href like:
 *   "/contests/abc400/submissions/12345678"
 */
export function extractSubmissionId(href) {
  if (typeof href !== "string") return null;
  const match = href.match(/\/submissions\/(\d+)/);
  if (!match) return null;
  const id = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * Parse an AtCoder submissions page Document into structured submission records.
 *
 * Expected columns in AtCoder's submissions table:
 *   0: Submission Time (<time>)
 *   1: Task (<a href="/contests/.../tasks/<taskScreenName>">)
 *   2: User (<a href="/users/<user>">)
 *   3: Language
 *   4: Score
 *   5: Code Size
 *   6: Status (span.label with text AC / WA / TLE / RE / CE / ...)
 *   7: Exec Time
 *   8: Memory
 *   9: Detail (<a href="/contests/.../submissions/<id>">)
 */
export function parseSubmissionsDocument(doc, { currentPage = null } = {}) {
  if (!doc) return { submissions: [], hasNextPage: false, userRatingClass: null };

  const rows = doc.querySelectorAll("table.table tbody tr");
  const submissions = [];
  let userRatingClass = null;

  for (const row of rows) {
    const cells = row.querySelectorAll("td");
    if (cells.length < 7) continue;

    if (!userRatingClass) {
      const colorSpan = cells[2].querySelector('span[class*="user-"]');
      if (colorSpan) {
        userRatingClass =
          Array.from(colorSpan.classList).find((c) => c.startsWith("user-")) || null;
      }
    }

    const timeEl = cells[0].querySelector("time") || cells[0];
    const timestampMs = parseAtCoderTimestamp(timeEl.textContent || "");
    if (timestampMs == null) continue;

    const taskLink = cells[1].querySelector('a[href*="/tasks/"]');
    const taskScreenName = taskLink
      ? extractTaskScreenName(taskLink.getAttribute("href") || "")
      : null;
    if (!taskScreenName) continue;

    const scoreText = (cells[4].textContent || "").trim();
    const score = Number.parseFloat(scoreText);

    // Status is inside a .label span (e.g. "AC", "WA", "TLE", "CE", "WJ").
    // Using the .label span avoids accidentally grabbing judging progress text if any.
    const statusEl = cells[6].querySelector(".label") || cells[6];
    const rawStatus = (statusEl.textContent || "").trim();
    const status = rawStatus.split(/\s+/)[0] || "";

    const detailLink = row.querySelector('a[href*="/submissions/"]');
    const submissionUrl = detailLink ? detailLink.getAttribute("href") : null;
    const submissionId = extractSubmissionId(submissionUrl);

    submissions.push({
      submissionId,
      timestampMs,
      taskScreenName,
      score: Number.isFinite(score) ? score : 0,
      status,
      submissionUrl,
    });
  }

  // Detect if a next page link exists in `.pagination` or `.pager`
  let hasNextPage = false;
  const nextPageRe =
    typeof currentPage === "number" && Number.isInteger(currentPage) && currentPage >= 1
      ? new RegExp(`[?&]page=${currentPage + 1}(?:&|$)`)
      : null;

  const paginationLinks = doc.querySelectorAll(".pagination a[href], .pager a[href]");
  for (const link of paginationLinks) {
    const rel = (link.getAttribute("rel") || "").toLowerCase();
    const text = (link.textContent || "").trim();
    const href = link.getAttribute("href") || "";
    const parentLi = link.closest?.("li");
    const isDisabled = parentLi?.classList?.contains("disabled");
    if (isDisabled) continue;

    if (
      rel === "next" ||
      text === ">" ||
      text === "»" ||
      text === "Next" ||
      nextPageRe?.test(href)
    ) {
      hasNextPage = true;
      break;
    }
  }

  // Fallback for numbered Bootstrap pagination without an explicit `>` / `Next` link:
  // check if the active page item has a non-disabled following sibling with a link.
  if (!hasNextPage) {
    const activeItems = doc.querySelectorAll(".pagination li.active");
    for (const activeLi of activeItems) {
      const nextLi = activeLi.nextElementSibling;
      if (nextLi && !nextLi.classList?.contains("disabled") && nextLi.querySelector?.("a[href]")) {
        hasNextPage = true;
        break;
      }
    }
  }

  return { submissions, hasNextPage, userRatingClass };
}

/**
 * Normalize AtCoder's 32px profile header flag asset (`/assets/flag32/BR.png`)
 * to the compact standings-table flag asset (`/assets/flag/BR.png`).
 */
export function normalizeStandingsFlagSrc(src) {
  if (typeof src !== "string" || !src) return null;
  return src.replace("/assets/flag32/", "/assets/flag/");
}

/**
 * Parse an AtCoder user profile page (`/users/<username>`) to extract rating color,
 * country flag, and rating icon (chevron/crown) for non-participants who upsolved.
 */
export function parseUserProfileDocument(doc, username) {
  if (!doc) return { ratingClass: null, flagSrc: null, iconSrc: null };

  const targetLower = typeof username === "string" ? username.trim().toLowerCase() : "";
  const container = doc.getElementById?.("main-container") || doc.body || doc;

  // Locate the user's main profile link (avoiding navbar links)
  let userLink = null;
  const candidateLinks = container.querySelectorAll('a.username[href^="/users/"]');
  for (const link of candidateLinks) {
    const text = (link.textContent || "").trim().toLowerCase();
    if (!targetLower || text === targetLower) {
      userLink = link;
      break;
    }
  }
  if (!userLink && candidateLinks.length > 0) {
    userLink = candidateLinks[0];
  }

  let ratingClass = null;
  if (userLink) {
    const span = userLink.querySelector('span[class*="user-"]');
    if (span) {
      ratingClass = Array.from(span.classList).find((c) => c.startsWith("user-")) || null;
    }
  }
  if (!ratingClass) {
    const dlSpan = container.querySelector('.dl-table span[class*="user-"]');
    if (dlSpan) {
      ratingClass = Array.from(dlSpan.classList).find((c) => c.startsWith("user-")) || null;
    }
  }

  const headerScope = userLink?.closest?.("h3, h2") || container;
  const profileScope = userLink?.closest?.(".col-md-3") || container;

  // Prefer the compact standings-size flag in `.dl-table` (`/assets/flag/XX.png`),
  // falling back to the 32px header flag (`/assets/flag32/XX.png`) normalized to `/assets/flag/`.
  const smallFlagImg = profileScope.querySelector('img[src*="/flag/"]');
  const headerFlagImg = headerScope.querySelector('img[src*="/flag32/"], img[src*="/flag/"]');
  const rawFlagSrc =
    smallFlagImg?.getAttribute("src") || headerFlagImg?.getAttribute("src") || null;
  const flagSrc = normalizeStandingsFlagSrc(rawFlagSrc);

  let iconSrc = null;
  const imgs = headerScope.querySelectorAll("img[src]");
  for (const img of imgs) {
    const src = img.getAttribute("src") || "";
    const cls = typeof img.className === "string" ? img.className : "";
    if (
      src.includes("/flag/") ||
      src.includes("/flag32/") ||
      cls.includes("fav") ||
      src.includes("fav") ||
      cls.includes("avatar") ||
      src.includes("avatar")
    ) {
      continue;
    }
    if (
      cls.includes("user-rating-stage") ||
      src.includes("/assets/user/") ||
      src.includes("crown")
    ) {
      iconSrc = src;
      break;
    }
  }

  return { ratingClass, flagSrc, iconSrc };
}

/**
 * Parse contest endTime from the DOM's `.contest-duration` element as a fallback
 * when `window.endTime` is not exposed.
 */
export function parseContestEndTimeFromDom(doc) {
  if (!doc) return null;
  const times = doc.querySelectorAll(".contest-duration time, small.contest-duration time");
  if (times.length >= 2) {
    return parseAtCoderTimestamp(times[1].textContent || "");
  }
  return null;
}
