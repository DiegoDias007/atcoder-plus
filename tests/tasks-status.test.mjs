import assert from "node:assert/strict";
import test from "node:test";
import { areAllTasksAccepted, computeTaskStatuses } from "../src/features/tasks-status/status.js";

test("computeTaskStatuses marks AC as ac, non-ignored failures as attempted, and ignores CE/WJ", () => {
  const submissions = [
    { taskScreenName: "abc400_a", status: "AC" },
    { taskScreenName: "abc400_b", status: "WA" },
    { taskScreenName: "abc400_b", status: "AC" },
    { taskScreenName: "abc400_c", status: "AC" },
    { taskScreenName: "abc400_c", status: "TLE" }, // Later WA/TLE must not downgrade AC
    { taskScreenName: "abc400_d", status: "WA" },
    { taskScreenName: "abc400_e", status: "CE" },
    { taskScreenName: "abc400_f", status: "WJ" },
    { taskScreenName: "other_x", status: "AC" },
  ];

  const allowed = new Set(["abc400_a", "abc400_b", "abc400_c", "abc400_d", "abc400_e", "abc400_f"]);
  const statuses = computeTaskStatuses(submissions, allowed);

  assert.deepEqual(statuses, {
    abc400_a: "ac",
    abc400_b: "ac",
    abc400_c: "ac",
    abc400_d: "attempted",
  });
});

test("areAllTasksAccepted returns true only when every required task has an AC", () => {
  const required = new Set(["abc400_a", "abc400_b"]);

  assert.equal(
    areAllTasksAccepted([{ taskScreenName: "abc400_a", status: "AC" }], required),
    false
  );
  assert.equal(
    areAllTasksAccepted(
      [
        { taskScreenName: "abc400_a", status: "AC" },
        { taskScreenName: "abc400_b", status: "WA" },
      ],
      required
    ),
    false
  );
  assert.equal(
    areAllTasksAccepted(
      [
        { taskScreenName: "abc400_a", status: "AC" },
        { taskScreenName: "abc400_b", status: "AC" },
      ],
      required
    ),
    true
  );
});
