import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSubmissionId,
  extractTaskScreenName,
  parseAtCoderTimestamp,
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
