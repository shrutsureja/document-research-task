import { describe, expect, it } from "vitest";
import { chunkDocument, chunkTable, chunkText } from "./chunker";

const header = ["Item", "Qty", "Price"];
const rows = Array.from({ length: 120 }, (_, i) => [
  `Item ${i + 1} with a long-ish name`,
  String(i + 1),
  `$${(i + 1) * 3}.00`,
]);

describe("chunkTable", () => {
  const groups = chunkTable({ header, rows }, "Table 3: Price list", 600);

  it("splits a large table into row groups that each repeat the caption and header", () => {
    expect(groups.length).toBeGreaterThan(3);
    for (const g of groups) {
      const lines = g.split("\n");
      expect(lines[0]).toBe("Table 3: Price list");
      expect(lines[2]).toBe("| Item | Qty | Price |");
      expect(lines[3]).toBe("| --- | --- | --- |");
    }
  });

  it("never splits a row: every row appears whole, once, in order", () => {
    const bodyLines = groups.flatMap((g) => g.split("\n").slice(4));
    expect(bodyLines).toHaveLength(rows.length);
    rows.forEach((r, i) => expect(bodyLines[i]).toBe(`| ${r.join(" | ")} |`));
  });

  it("keeps a single row larger than the target whole", () => {
    const big = chunkTable({ header: ["A"], rows: [["x".repeat(900)], ["y"]] }, undefined, 300);
    expect(big).toHaveLength(2);
    expect(big[0]).toContain("x".repeat(900));
  });
});

describe("chunkText", () => {
  it("packs lines up to the target and splits long lines on sentences", () => {
    const text = Array.from({ length: 40 }, (_, i) => `Line ${i} says something useful about the topic.`).join("\n");
    const chunks = chunkText(text, 400);
    expect(chunks.length).toBeGreaterThan(4);
    expect(chunks.every((c) => c.length <= 400)).toBe(true);
    expect(chunks.join("\n")).toBe(text);
    const long = chunkText("First sentence here. ".repeat(50), 200);
    expect(long.every((c) => c.length <= 200)).toBe(true);
  });
});

describe("chunkDocument", () => {
  it("keeps chunks on their page and carries the caption to a continued table", () => {
    const chunks = chunkDocument([
      {
        pageNo: 1,
        blocks: [
          { kind: "text", text: "Intro\nTable 1: Staff" },
          { kind: "table", header: ["Name", "Role"], rows: [["Ann", "Dev"]], continued: false },
        ],
      },
      {
        pageNo: 2,
        blocks: [
          { kind: "table", header: ["Name", "Role"], rows: [["Bob", "Ops"]], continued: true },
          { kind: "text", text: "Outro" },
        ],
      },
    ]);
    expect(chunks.map((c) => [c.pageNo, c.kind])).toEqual([
      [1, "text"],
      [1, "table"],
      [2, "table"],
      [2, "text"],
    ]);
    expect(chunks[1]?.content.startsWith("Table 1: Staff\n\n| Name | Role |")).toBe(true);
    expect(chunks[2]?.content.startsWith("Table 1: Staff (continued)\n\n| Name | Role |")).toBe(true);
  });
});
