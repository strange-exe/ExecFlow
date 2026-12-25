import { describe, expect, it } from "vitest";
import { labelInName } from "../core/label-in-name";
import { countedName, type ProblemCounts } from "./problems";

describe("a tab carrying the problems count", () => {
  const cases: [ProblemCounts, string][] = [
    [{ errors: 0, warnings: 0, total: 0 }, "Problems"],
    [{ errors: 1, warnings: 0, total: 1 }, "Problems 1 (1 error)"],
    [{ errors: 1, warnings: 0, total: 2 }, "Problems 2 (1 error, 1 note)"],
    [{ errors: 2, warnings: 1, total: 3 }, "Problems 3 (2 errors, 1 warning)"],
  ];

  it("is named by its word and the count it shows, then what the count is made of", () => {
    for (const [counts, name] of cases) expect(countedName("Problems", counts)).toBe(name);
    expect(countedName("Output", { errors: 1, warnings: 0, total: 1 })).toBe("Output 1 (1 error)");
  });

  it("holds the words it shows, the count included (WCAG 2.5.3)", () => {
    for (const [counts] of cases) {
      const shown = counts.total ? `Problems ${counts.total}` : "Problems";
      expect(labelInName(shown, countedName("Problems", counts))).toBe(true);
    }
  });
});
