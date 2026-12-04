import { describe, expect, it } from "vitest";
import { diffTrees, NO_TREE_CHANGE } from "./tree-diff.ts";

const filler = Array.from({ length: 30 }, (_, i) => `  - [${i + 10}] AXButton (filler ${i}) [actions=[press]]`);
const tree = (...rows: string[]) => ['- [0] AXWindow "W"', ...rows, ...filler].join("\n");

describe("diffTrees", () => {
  it("says so when nothing changed", () => {
    expect(diffTrees(tree("  - [1] AXButton (A)"), tree("  - [1] AXButton (A)"))).toBe(NO_TREE_CHANGE);
  });

  it("reports a changed value once, not as a removal and an addition", () => {
    const diff = diffTrees(tree('  - [1] AXTextField = "a" [id=f]'), tree('  - [1] AXTextField = "b" [id=f]'))!;
    expect(diff.split("\n").slice(1)).toEqual(['~ [1] AXTextField = "b" [id=f]']);
  });

  it("reports added and removed rows, the removed one by its old index", () => {
    const diff = diffTrees(tree("  - [1] AXButton (A) [id=a]"), tree("  - [1] AXCheckBox (B) [id=b]"))!;
    expect(diff.split("\n").slice(1)).toEqual(["+ [1] AXCheckBox (B) [id=b]", "- [1] AXButton (A) [id=a]"]);
  });

  it("says which unchanged rows were renumbered", () => {
    const before = ['- [0] AXWindow "W"', "  - [1] AXButton (A)", "  - [2] AXButton (B)", ...filler].join("\n");
    const after = [
      '- [0] AXWindow "W"',
      "  - [1] AXSheet (New)",
      "  - [2] AXButton (A)",
      "  - [3] AXButton (B)",
      ...filler,
    ].join("\n");
    const diff = diffTrees(before, after)!;
    expect(diff).toContain("Renumbered: [1]-[2] are now [2]-[3].");
    expect(diff).toContain("+ [1] AXSheet (New)");
    expect(diff).not.toContain("AXButton (A)");
  });

  it("keeps a row whose label has newlines together", () => {
    const before = tree('  - [1] AXButton "x" custom_actions=["first"]');
    const after = tree('  - [1] AXButton "x" custom_actions=["first\ntarget:0x0"]');
    expect(diffTrees(before, after)).toContain('~ [1] AXButton "x" custom_actions=["first\ntarget:0x0"]');
  });

  it("compares the notes above the tree as well", () => {
    const diff = diffTrees(tree(), `[the 'pid_keyboard' input route is refused]\n${tree()}`)!;
    expect(diff).toContain("+ [the 'pid_keyboard' input route is refused]");
  });

  it("leaves a mostly different tree to be shown whole", () => {
    const other = ['- [0] AXWindow "Other"', ...filler.map((row) => row.replace("filler", "other"))].join("\n");
    expect(diffTrees(tree(), other)).toBeUndefined();
  });
});
