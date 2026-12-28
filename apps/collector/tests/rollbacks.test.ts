import { describe, expect, it } from "vitest";
import { judgeRollbacks, rollbackPercent, transactionsBetween } from "../src/lib/rollbacks.js";

const check = (percent: number, total = 10_000) => ({ rollbacks: (total * percent) / 100, commits: total - (total * percent) / 100 });
const usual = (percent: number, checks = 12) => Array.from({ length: checks }, () => check(percent));

describe("rollbacks", () => {
  it("are judged by their share, not their number", () => {
    expect(judgeRollbacks(check(9, 1_000_000), [])).toBeNull();
    expect(judgeRollbacks(check(10), [])).toBe("warning");
    expect(judgeRollbacks({ rollbacks: 49, commits: 0 }, [])).toBeNull();
    expect(judgeRollbacks({ rollbacks: 50, commits: 0 }, [])).toBe("warning");
  });

  it("are an error only after a sudden rise, compared with at least an hour", () => {
    expect(judgeRollbacks(check(15), usual(15))).toBe("warning");
    expect(judgeRollbacks(check(29), usual(10))).toBe("warning");
    expect(judgeRollbacks(check(30), usual(10))).toBe("error");
    expect(judgeRollbacks(check(30), usual(10, 11))).toBe("warning");
    // One bad hour in a day doesn't become the usual share
    expect(judgeRollbacks(check(30), [...usual(1, 20), ...usual(40, 12)])).toBe("error");
  });

  it("are counted between checks, also after a reset and past a check that failed", () => {
    expect(transactionsBetween([
      { commits: 100, rollbacks: 10 }, { commits: 150, rollbacks: 15 }, { commits: null, rollbacks: null },
      { commits: 250, rollbacks: 20 }, { commits: 30, rollbacks: 2 },
    ])).toEqual([{ commits: 50, rollbacks: 5 }, { commits: 100, rollbacks: 5 }, { commits: 30, rollbacks: 2 }]);
    expect(transactionsBetween([{ commits: 1, rollbacks: 1 }])).toEqual([]);
    expect(rollbackPercent({ commits: 0, rollbacks: 0 })).toBe(0);
  });
});
