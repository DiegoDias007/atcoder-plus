const PENDING_VERDICTS = new Set(["WJ", "WR", ""]);
const JUDGING_PROGRESS_RE = /^\d+\/\d+$/;

export function isPendingVerdict(status) {
  const text = typeof status === "string" ? status.trim() : "";
  return PENDING_VERDICTS.has(text) || JUDGING_PROGRESS_RE.test(text);
}

export function parseAtCoderTimestamp(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(ms) ? ms : null;
}

export function extractTaskScreenName(href) {
  const m = typeof href === "string" ? href.match(/\/tasks\/([^/?#]+)/) : null;
  return m ? m[1] : null;
}

export function extractSubmissionId(href) {
  const m = typeof href === "string" ? href.match(/\/submissions\/(\d+)/) : null;
  if (!m) return null;
  const id = Number.parseInt(m[1], 10);
  return Number.isSafeInteger(id) ? id : null;
}

export function normalizeStandingsFlagSrc(src) {
  return typeof src === "string" && src ? src.replace("/assets/flag32/", "/assets/flag/") : null;
}

function findUserColorClass(el) {
  const span = el?.querySelector?.('span[class*="user-"]');
  return span ? Array.from(span.classList).find((c) => c.startsWith("user-")) || null : null;
}

export function parseSubmissionsDocument(doc, { currentPage = null } = {}) {
  if (!doc) return { submissions: [], hasNextPage: false, userRatingClass: null };
  const submissions = [];
  let userRatingClass = null;

  for (const row of doc.querySelectorAll("table.table tbody tr")) {
    const cells = row.querySelectorAll("td");
    if (cells.length < 7) continue;
    if (!userRatingClass) userRatingClass = findUserColorClass(cells[2]);

    const timestampMs = parseAtCoderTimestamp(
      (cells[0].querySelector("time") || cells[0]).textContent || ""
    );
    if (timestampMs == null) continue;

    const taskLink = cells[1].querySelector('a[href*="/tasks/"]');
    const taskScreenName = taskLink
      ? extractTaskScreenName(taskLink.getAttribute("href") || "")
      : null;
    if (!taskScreenName) continue;

    const score = Number.parseFloat((cells[4].textContent || "").trim());
    const status =
      ((cells[6].querySelector(".label") || cells[6]).textContent || "").trim().split(/\s+/)[0] ||
      "";
    const detailLink = row.querySelector('a[href*="/submissions/"]');
    const submissionUrl = detailLink ? detailLink.getAttribute("href") : null;

    submissions.push({
      submissionId: extractSubmissionId(submissionUrl),
      timestampMs,
      taskScreenName,
      score: Number.isFinite(score) ? score : 0,
      status,
      submissionUrl,
    });
  }

  let hasNextPage = false;
  const nextPageRe =
    typeof currentPage === "number" && Number.isInteger(currentPage) && currentPage >= 1
      ? new RegExp(`[?&]page=${currentPage + 1}(?:&|$)`)
      : null;

  for (const link of doc.querySelectorAll(".pagination a[href], .pager a[href]")) {
    if (link.closest?.("li")?.classList?.contains("disabled")) continue;
    const rel = (link.getAttribute("rel") || "").toLowerCase();
    const text = (link.textContent || "").trim();
    const href = link.getAttribute("href") || "";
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

  if (!hasNextPage) {
    for (const activeLi of doc.querySelectorAll(".pagination li.active")) {
      const nextLi = activeLi.nextElementSibling;
      if (nextLi && !nextLi.classList?.contains("disabled") && nextLi.querySelector?.("a[href]")) {
        hasNextPage = true;
        break;
      }
    }
  }

  return { submissions, hasNextPage, userRatingClass };
}

export function parseUserProfileDocument(doc, username) {
  if (!doc) return { ratingClass: null, flagSrc: null, iconSrc: null };
  const targetLower = typeof username === "string" ? username.trim().toLowerCase() : "";
  const container = doc.getElementById?.("main-container") || doc.body || doc;
  const links = container.querySelectorAll('a.username[href^="/users/"]');
  let userLink = null;
  for (const link of links) {
    if (!targetLower || (link.textContent || "").trim().toLowerCase() === targetLower) {
      userLink = link;
      break;
    }
  }
  userLink ||= links[0] || null;

  const ratingClass =
    findUserColorClass(userLink) ||
    findUserColorClass(container.querySelector?.(".dl-table")) ||
    (() => {
      const s = container.querySelector?.('.dl-table span[class*="user-"]');
      return s ? Array.from(s.classList).find((c) => c.startsWith("user-")) || null : null;
    })();

  const headerScope = userLink?.closest?.("h3, h2") || container;
  const profileScope = userLink?.closest?.(".col-md-3") || container;
  const flagImg =
    profileScope.querySelector('img[src*="/flag/"]') ||
    headerScope.querySelector('img[src*="/flag32/"], img[src*="/flag/"]');
  const flagSrc = normalizeStandingsFlagSrc(flagImg?.getAttribute("src") || null);

  let iconSrc = null;
  for (const img of headerScope.querySelectorAll("img[src]")) {
    const src = img.getAttribute("src") || "";
    const cls = typeof img.className === "string" ? img.className : "";
    if (/\/flag32?\/|fav|avatar/.test(src) || /fav|avatar/.test(cls)) continue;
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

export function parseContestEndTimeFromDom(doc) {
  const times = doc?.querySelectorAll?.(".contest-duration time, small.contest-duration time");
  return times && times.length >= 2 ? parseAtCoderTimestamp(times[1].textContent || "") : null;
}

export function sliceMainContainerHtml(html) {
  if (typeof html !== "string") return "";
  const start = html.indexOf('id="main-container"');
  if (start === -1) return html;
  const tagStart = html.lastIndexOf("<div", start);
  if (tagStart === -1) return html;
  const footer = html.indexOf("<footer", start);
  return footer !== -1 ? html.slice(tagStart, footer) : html.slice(tagStart);
}
