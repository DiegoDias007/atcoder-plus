import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSubmissionId,
  extractTaskScreenName,
  isPendingVerdict,
  normalizeStandingsFlagSrc,
  parseAtCoderTimestamp,
  parseSubmissionsDocument,
  parseUserProfileDocument,
  sliceMainContainerHtml,
} from "../src/atcoder/parsers.js";

test("parseAtCoderTimestamp parses JST and ISO formats accurately", () => {
  const jst = parseAtCoderTimestamp("2026-04-12 22:45:10+0900");
  assert.equal(jst, Date.parse("2026-04-12T22:45:10+09:00"));

  const colonOffset = parseAtCoderTimestamp("2026-04-12 22:45:10+09:00");
  assert.equal(colonOffset, jst);

  assert.equal(parseAtCoderTimestamp(""), null);
  assert.equal(parseAtCoderTimestamp("not-a-date"), null);
});

test("extractTaskScreenName pulls task ID from AtCoder task URLs", () => {
  assert.equal(extractTaskScreenName("/contests/abc400/tasks/abc400_d"), "abc400_d");
  assert.equal(
    extractTaskScreenName("https://atcoder.jp/contests/arc180/tasks/arc180_a?lang=en"),
    "arc180_a"
  );
  assert.equal(extractTaskScreenName("/contests/abc400/standings"), null);
});

test("extractSubmissionId extracts numeric IDs from AtCoder submission URLs", () => {
  assert.equal(extractSubmissionId("/contests/abc400/submissions/51234567"), 51234567);
  assert.equal(
    extractSubmissionId("https://atcoder.jp/contests/arc180/submissions/98765?lang=en"),
    98765
  );
  assert.equal(extractSubmissionId("/contests/abc400/submissions/me"), null);
  assert.equal(extractSubmissionId(null), null);
});

test("normalizeStandingsFlagSrc maps 32px profile flags to compact standings flags", () => {
  assert.equal(
    normalizeStandingsFlagSrc("//img.atcoder.jp/assets/flag32/BR.png"),
    "//img.atcoder.jp/assets/flag/BR.png"
  );
  assert.equal(
    normalizeStandingsFlagSrc("//img.atcoder.jp/assets/flag/JP.png"),
    "//img.atcoder.jp/assets/flag/JP.png"
  );
  assert.equal(normalizeStandingsFlagSrc(null), null);
});

test("parseUserProfileDocument extracts ratingClass, compact flagSrc, and rating stage icon while ignoring avatar and fav button", () => {
  const makeImg = (src, className = "") => ({
    className,
    getAttribute: (attr) => (attr === "src" ? src : null),
  });

  const flag32Img = makeImg("//img.atcoder.jp/assets/flag32/BR.png");
  const stageImg = makeImg("//img.atcoder.jp/assets/user/user-cyan-2.png", "user-rating-stage-l");
  const favImg = makeImg("//img.atcoder.jp/assets/icon/unfav.png", "fav-btn");
  const avatarImg = makeImg("//img.atcoder.jp/assets/icon/avatar.png", "avatar");
  const smallFlagImg = makeImg("//img.atcoder.jp/assets/flag/BR.png");

  const headerScope = {
    querySelector: (sel) => (sel.includes("/flag32/") ? flag32Img : null),
    querySelectorAll: () => [flag32Img, stageImg, favImg],
  };

  const profileScope = {
    querySelector: (sel) => (sel.includes("/flag/") ? smallFlagImg : null),
    querySelectorAll: () => [flag32Img, stageImg, favImg, avatarImg, smallFlagImg],
  };

  const userLink = {
    textContent: "Friend1",
    querySelector: () => ({ classList: ["user-cyan"] }),
    closest: (sel) => (sel.includes(".col-md-3") ? profileScope : headerScope),
  };

  const fakeDoc = {
    getElementById: () => ({
      querySelectorAll: (sel) => (sel.includes("a.username") ? [userLink] : []),
      querySelector: () => null,
    }),
  };

  assert.deepEqual(parseUserProfileDocument(fakeDoc, "Friend1"), {
    ratingClass: "user-cyan",
    flagSrc: "//img.atcoder.jp/assets/flag/BR.png",
    iconSrc: "//img.atcoder.jp/assets/user/user-cyan-2.png",
  });

  // Fallback when only flag32 exists in h3 (no dl-table flag) and crown icon is used
  const crownImg = makeImg("//img.atcoder.jp/assets/icon/crown_gold.png");
  headerScope.querySelectorAll = () => [flag32Img, crownImg, favImg];
  profileScope.querySelector = () => null;

  assert.deepEqual(parseUserProfileDocument(fakeDoc, "Friend1"), {
    ratingClass: "user-cyan",
    flagSrc: "//img.atcoder.jp/assets/flag/BR.png",
    iconSrc: "//img.atcoder.jp/assets/icon/crown_gold.png",
  });
});

test("isPendingVerdict matches WJ, WR, empty, and active judging progress like 12/45", () => {
  assert.equal(isPendingVerdict("WJ"), true);
  assert.equal(isPendingVerdict("WR"), true);
  assert.equal(isPendingVerdict(""), true);
  assert.equal(isPendingVerdict("12/45"), true);
  assert.equal(isPendingVerdict("AC"), false);
  assert.equal(isPendingVerdict("WA"), false);
  assert.equal(isPendingVerdict("CE"), false);
});

test("parseSubmissionsDocument parses rows, CE colspan rows, and numbered pagination without explicit next arrow", () => {
  const makeLink = (href, text, { rel = "", disabled = false } = {}) => ({
    textContent: text,
    getAttribute: (attr) => (attr === "href" ? href : attr === "rel" ? rel : null),
    closest: () => ({ classList: { contains: (c) => disabled && c === "disabled" } }),
  });

  const makeRow = ({ time, taskHref, ratingClass, score, statusText, detailHref }) => {
    const cells = [
      { querySelector: () => ({ textContent: time }), textContent: time },
      { querySelector: () => makeLink(taskHref, "Task") },
      {
        querySelector: () => (ratingClass ? { classList: [ratingClass] } : null),
      },
      { textContent: "C++" },
      { textContent: score },
      { textContent: "100 Byte" },
      { querySelector: () => ({ textContent: statusText }), textContent: statusText },
    ];
    return {
      querySelectorAll: (sel) => (sel === "td" ? cells : []),
      querySelector: (sel) =>
        sel.includes("/submissions/") ? makeLink(detailHref, "Detail") : null,
    };
  };

  const rows = [
    makeRow({
      time: "2026-04-12 22:45:10+0900",
      taskHref: "/contests/abc400/tasks/abc400_c",
      ratingClass: "user-cyan",
      score: "300",
      statusText: "AC",
      detailHref: "/contests/abc400/submissions/51000002",
    }),
    makeRow({
      time: "2026-04-12 22:40:00+0900",
      taskHref: "/contests/abc400/tasks/abc400_d",
      ratingClass: null,
      score: "0",
      statusText: "12/45",
      detailHref: "/contests/abc400/submissions/51000001",
    }),
  ];

  // Numbered pagination with only "1" and "2" (no ">" or "»" arrow)
  const page2Link = makeLink("/contests/abc400/submissions?f.User=alice&page=2", "2");
  const numberedDoc = {
    querySelectorAll: (sel) => {
      if (sel === "table.table tbody tr") return rows;
      if (sel.includes(".pagination a[href]")) return [page2Link];
      return [];
    },
  };

  const parsed = parseSubmissionsDocument(numberedDoc, { currentPage: 1 });
  assert.equal(parsed.submissions.length, 2);
  assert.equal(parsed.userRatingClass, "user-cyan");
  assert.equal(parsed.submissions[0].submissionId, 51000002);
  assert.equal(parsed.submissions[0].status, "AC");
  assert.equal(parsed.submissions[1].status, "12/45");
  assert.equal(parsed.hasNextPage, true);

  // Disabled next link on last page returns hasNextPage=false
  const disabledNext = makeLink("/contests/abc400/submissions?page=2", "»", { disabled: true });
  const lastPageDoc = {
    querySelectorAll: (sel) => {
      if (sel === "table.table tbody tr") return rows;
      if (sel.includes(".pagination a[href]")) return [disabledNext];
      return [];
    },
  };
  assert.equal(parseSubmissionsDocument(lastPageDoc, { currentPage: 2 }).hasNextPage, false);
});

test("sliceMainContainerHtml strips head, navbar, and footer before DOMParser", () => {
  const html =
    '<html><head><script>big()</script></head><body><nav>menu</nav><div id="main-container" class="container"><table><tr></tr></table></div><footer>foot</footer></body></html>';
  assert.equal(
    sliceMainContainerHtml(html),
    '<div id="main-container" class="container"><table><tr></tr></table></div>'
  );
  assert.equal(sliceMainContainerHtml("<div>plain</div>"), "<div>plain</div>");
});
