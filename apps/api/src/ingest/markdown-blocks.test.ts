import { describe, expect, it } from "vitest";
import { parseMarkdownBlocks, splitRow } from "./markdown-blocks";

describe("parseMarkdownBlocks", () => {
  it("splits text and tables, keeping escaped pipes in cells", () => {
    const md = [
      "# Results",
      "",
      "Revenue by segment",
      "",
      "| Segment | 2024 |",
      "| :--- | ---: |",
      "| A \\| B | 1 |",
      "| C | 2 |",
      "",
      "After.",
    ].join("\n");
    expect(parseMarkdownBlocks(md)).toEqual([
      { kind: "text", text: "# Results\n\nRevenue by segment" },
      { kind: "table", header: ["Segment", "2024"], rows: [["A | B", "1"], ["C", "2"]], continued: false },
      { kind: "text", text: "After." },
    ]);
  });

  it("leaves pipe lines without a separator row as text", () => {
    expect(parseMarkdownBlocks("| not | a table |\nplain")).toEqual([{ kind: "text", text: "| not | a table |\nplain" }]);
  });

  it("splitRow handles rows without outer pipes and empty cells", () => {
    expect(splitRow("a | | c")).toEqual(["a", "", "c"]);
  });
});
