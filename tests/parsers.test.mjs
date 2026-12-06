import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSubmissionId,
  extractTaskScreenName,
  normalizeStandingsFlagSrc,
  parseAtCoderTimestamp,
  parseUserProfileDocument,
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
