import assert from "node:assert/strict";
import test from "node:test";
import { createBackgroundHandler, projectKenkoooPayload } from "../src/background.js";

test("projectKenkoooPayload strips unused fields from models, problems, and submissions", () => {
  const models = projectKenkoooPayload(
    "https://kenkoooo.com/atcoder/resources/problem-models.json",
    {
      abc100_a: { difficulty: 120, slope: 0.1, intercept: -2, is_experimental: false },
      abc100_b: { is_experimental: true },
    }
  );
  assert.deepEqual(models, { abc100_a: 120 });

  const problems = projectKenkoooPayload("https://kenkoooo.com/atcoder/resources/problems.json", [
    { id: "abc100_a", contest_id: "abc100", title: "A. Happy Birthday!", name: "Happy Birthday!" },
    { id: "abc100_b", contest_id: "abc100", name: "Ringo's Favorite Numbers" },
  ]);
  assert.deepEqual(problems, {
    abc100_a: "A. Happy Birthday!",
    abc100_b: "Ringo's Favorite Numbers",
  });

  const subs = projectKenkoooPayload(
    "https://kenkoooo.com/atcoder/atcoder-api/v3/user/submissions?user=alice&from_second=0",
    [
      {
        id: 42,
        epoch_second: 1700000000,
        problem_id: "abc100_a",
        contest_id: "abc100",
        user_id: "alice",
        language: "C++",
        point: 100,
        length: 256,
        result: "AC",
        execution_time: 5,
      },
    ]
  );
  assert.deepEqual(subs, [[42, 1700000000, "abc100_a", "abc100", "C++", 100, 256, "AC", 5]]);
});

test("background handler deduplicates concurrent tabs and handles ETag 304 responses", async () => {
  let fetches = 0;
  let lastHeaders = null;
  let resolveFirst = null;

  const handler = createBackgroundHandler({
    fetchImpl: async (_url, opts) => {
      fetches += 1;
      lastHeaders = opts.headers;
      if (fetches === 1) {
        await new Promise((r) => {
          resolveFirst = r;
        });
        return {
          ok: true,
          status: 200,
          headers: new Map([["ETag", '"v1"']]),
          json: async () => ({ abc100_a: { difficulty: 400, slope: 0.2 } }),
        };
      }
      return {
        ok: false,
        status: 304,
        headers: new Map([["ETag", '"v1"']]),
        json: async () => {
          throw new Error("should not parse 304 body");
        },
      };
    },
  });

  const url = "https://kenkoooo.com/atcoder/resources/problem-models.json";
  const call = (msg) =>
    new Promise((resolve) => {
      handler(msg, null, resolve);
    });

  // Two tabs fetch concurrently -> single network request
  const p1 = call({ type: "au_fetch_json", url, requestId: "r1" });
  const p2 = call({ type: "au_fetch_json", url, requestId: "r2" });
  resolveFirst();
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(fetches, 1);
  assert.deepEqual(r1.data, { abc100_a: 400 });
  assert.equal(r1.etag, '"v1"');
  assert.deepEqual(r2.data, { abc100_a: 400 });

  // Client with matching ETag receives lightweight 304 with null data
  const r3 = await call({ type: "au_fetch_json", url, requestId: "r3", ifNoneMatch: '"v1"' });
  assert.equal(fetches, 2);
  assert.equal(lastHeaders["If-None-Match"], '"v1"');
  assert.equal(r3.ok, true);
  assert.equal(r3.status, 304);
  assert.equal(r3.notModified, true);
  assert.equal(r3.data, null);
});
