((root, factory) => {
  const exportsObj = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exportsObj;
  } else {
    root.AtCoderUpsolveParser = exportsObj;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  /**
   * Parse an AtCoder timestamp string such as:
   *   "2026-04-12 22:45:10+0900"
   *   "2026-04-12 22:45:10+09:00"
   *   "2026-04-12T22:45:10Z"
   * Returns epoch milliseconds, or null if invalid.
   */
  function parseAtCoderTimestamp(text) {
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    if (!trimmed) return null;
    const normalized = trimmed
      .replace(" ", "T")
      .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : null;
  }

  /**
   * Extract the task screen name from a task href like:
   *   "/contests/abc400/tasks/abc400_d"
   */
  function extractTaskScreenName(href) {
    if (typeof href !== "string") return null;
    const match = href.match(/\/tasks\/([^/?#]+)/);
    return match ? match[1] : null;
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
  function parseSubmissionsDocument(doc) {
    if (!doc) return { submissions: [], hasNextPage: false };

    const rows = doc.querySelectorAll("table.table tbody tr");
    const submissions = [];

    for (const row of rows) {
      const cells = row.querySelectorAll("td");
      if (cells.length < 7) continue;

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

      submissions.push({
        timestampMs,
        taskScreenName,
        score: Number.isFinite(score) ? score : 0,
        status,
        submissionUrl,
      });
    }

    // Detect if a next page link exists in pagination
    let hasNextPage = false;
    const paginationLinks = doc.querySelectorAll(".pagination a[href]");
    for (const link of paginationLinks) {
      const rel = (link.getAttribute("rel") || "").toLowerCase();
      const text = (link.textContent || "").trim();
      const parentLi = link.closest("li");
      const isDisabled = parentLi && parentLi.classList.contains("disabled");
      if (!isDisabled && (rel === "next" || text === ">" || text === "»" || text === "Next")) {
        hasNextPage = true;
        break;
      }
    }

    return { submissions, hasNextPage };
  }

  /**
   * Parse contest endTime from the DOM's `.contest-duration` element as a fallback
   * when `window.endTime` is not exposed.
   */
  function parseContestEndTimeFromDom(doc) {
    if (!doc) return null;
    const times = doc.querySelectorAll(".contest-duration time, small.contest-duration time");
    if (times.length >= 2) {
      return parseAtCoderTimestamp(times[1].textContent || "");
    }
    return null;
  }

  return {
    parseAtCoderTimestamp,
    extractTaskScreenName,
    parseSubmissionsDocument,
    parseContestEndTimeFromDom,
  };
});
