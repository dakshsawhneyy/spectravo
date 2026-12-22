import { describe, expect, it } from "vitest";
import { ADDED_WARN_AT, DUE_BACKLOG_BUDGET, heavyFileLine, overBudgetMessage } from "./queue-backlog-budget";

// S-190: the pure part of the publish-queue backlog guard (the part that reads the database is queue-backlog-budget.int.test.ts).
describe("queue backlog guard: the judging", () => {
  it("a file that leaves the queue at or under the budget passes, one job over fails and the sentence names the file and the numbers", () => {
    expect(overBudgetMessage("src/lib/x.int.test.ts", { dueTotal: DUE_BACKLOG_BUDGET, addedByThisFile: 5 })).toBeNull();
    const m = overBudgetMessage("src/lib/x.int.test.ts", { dueTotal: DUE_BACKLOG_BUDGET + 1, addedByThisFile: 7 });
    expect(m).toContain("src/lib/x.int.test.ts");
    expect(m).toContain(`${DUE_BACKLOG_BUDGET + 1} due publish jobs`);
    expect(m).toContain("this file added 7");
    expect(m).toContain("afterAll");
  });

  it("a file that adds a lot gets one log line, a small one gets none", () => {
    expect(heavyFileLine("a.int.test.ts", { dueTotal: 500, addedByThisFile: ADDED_WARN_AT - 1 })).toBeNull();
    expect(heavyFileLine("a.int.test.ts", { dueTotal: 500, addedByThisFile: ADDED_WARN_AT })).toBe(
      `[queue-backlog] a.int.test.ts left ${ADDED_WARN_AT} publish jobs behind (500 due in total)`,
    );
  });

});
