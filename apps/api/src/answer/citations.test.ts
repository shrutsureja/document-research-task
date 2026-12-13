import { describe, expect, it } from "vitest";
import { checkAnswer, splitSentences } from "./citations";

const sources = new Map([
  [
    "S1",
    "# Revenue and headcount by segment\n\n| Segment | Revenue 2024 | Revenue 2025 |\n| --- | --- | --- |\n| Consumer | 4,210 | 4,655 |\n| Enterprise | 6,980 | 7,402 |",
  ],
  ["S2", "Headcount grew in every segment. The public sector team had 98 staff in 2024."],
]);

describe("splitSentences", () => {
  it("keeps labels after the full stop with their sentence and doesn't split decimals", () => {
    expect(splitSentences("Revenue was 4.5 million [S1]. Staff grew. [S2] Then it fell [S1].")).toEqual([
      "Revenue was 4.5 million [S1].",
      "Staff grew. [S2]",
      "Then it fell [S1].",
    ]);
  });
});

describe("checkAnswer", () => {
  it("supports a sentence whose label, numbers and words match the cited source", () => {
    const r = checkAnswer("Enterprise revenue in 2025 was 7,402 [S1].", sources);
    expect(r.supportedCount).toBe(1);
    expect(r.segments[0]).toMatchObject({ supported: true, labels: ["S1"], reasons: [] });
    expect([...r.citedLabels]).toEqual(["S1"]);
  });

  it("flags a wrong number even with the right label", () => {
    const r = checkAnswer("Enterprise revenue in 2025 was 7,420 [S1].", sources);
    expect(r.segments[0]?.supported).toBe(false);
    expect(r.segments[0]?.reasons.join()).toMatch(/numbers not in the cited source: 7420/);
  });

  it("flags a sentence without a label, and a label that wasn't sent", () => {
    const r = checkAnswer("Enterprise revenue was 7,402.\n\nConsumer revenue was 4,655 [S9].", sources);
    expect(r.segments.map((s) => s.reasons[0])).toEqual(["cites no source", "cites a source that wasn't provided"]);
    expect(r.supportedCount).toBe(0);
  });

  it("flags wording that isn't in the cited source", () => {
    const r = checkAnswer("The company opened three new offices in Lisbon and Berlin [S2].", sources);
    expect(r.segments[0]?.reasons).toContain("wording doesn't match the cited source");
  });

  it("checks the number against the cited source only, not another one", () => {
    const r = checkAnswer("The public sector team had 98 staff in 2024 [S1].", sources);
    expect(r.segments[0]?.supported).toBe(false);
    expect(checkAnswer("The public sector team had 98 staff in 2024 [S2].", sources).supportedCount).toBe(1);
  });

  it("checks list items, leaves headings unchecked, and lets table rows inherit the label before them", () => {
    const answer = [
      "## Revenue",
      "",
      "- Consumer revenue in 2025 was 4,655 [S1].",
      "- Enterprise revenue in 2025 was 9,999 [S1].",
      "",
      "Revenue by segment [S1]:",
      "",
      "| Segment | 2025 |",
      "| --- | --- |",
      "| Consumer | 4,655 |",
    ].join("\n");
    const r = checkAnswer(answer, sources);
    expect(r.segments.map((s) => [s.block, s.supported])).toEqual([
      ["heading", null],
      ["list", true],
      ["list", false],
      ["paragraph", true],
      ["table", null],
      ["table", true],
    ]);
  });

  it("a short lead-in line before a list or table isn't a claim and isn't checked", () => {
    const r = checkAnswer("**Revenue by segment:**\n\n- Consumer revenue in 2025 was 4,655 [S1].", sources);
    expect(r.segments.map((s) => s.supported)).toEqual([null, true]);
    // A lead-in with a number in it is a claim.
    const n = checkAnswer("Revenue in 2025 was 9,999:\n\n- Consumer revenue in 2025 was 4,655 [S1].", sources);
    expect(n.segments[0]?.supported).toBe(false);
    // A colon line with no list after it is still checked.
    expect(checkAnswer("Here is the answer:", sources).segments[0]?.supported).toBe(false);
  });

  it("a short title on its own line is structure; a title with a number is still a claim", () => {
    const answer = [
      "**Technical skills**",
      "",
      "- Consumer revenue in 2025 was 4,655 [S1].",
      "",
      "Other strengths from the summary",
      "",
      "The public sector team had 98 staff in 2024 [S2].",
      "",
      "**Revenue grew 40% in 2025**",
      "",
      "- Enterprise revenue in 2025 was 7,402 [S1].",
    ].join("\n");
    const r = checkAnswer(answer, sources);
    expect(r.segments.map((s) => [s.block, s.supported])).toEqual([
      ["heading", null],
      ["list", true],
      ["heading", null],
      ["paragraph", true],
      ["paragraph", false],
      ["list", true],
    ]);
    // A one-line sentence is not a title, and nor is a long line or the last line.
    expect(checkAnswer("Revenue rose sharply.\n\n- Consumer revenue in 2025 was 4,655 [S1].", sources).segments[0]?.supported).toBe(false);
    expect(
      checkAnswer("**Everything the company did well across all of its many segments**\n\nMore.", sources).segments[0]?.block,
    ).toBe("paragraph");
    expect(checkAnswer("Some closing words", sources).segments[0]?.supported).toBe(false);
  });

  it("an unlabelled sentence is checked against its paragraph's labels, and must still match them", () => {
    const ok = checkAnswer("Enterprise revenue in 2025 was 7,402. Consumer revenue in 2025 was 4,655 [S1].", sources);
    expect(ok.segments.map((s) => s.supported)).toEqual([true, true]);
    const wrong = checkAnswer("Enterprise revenue in 2025 was 9,100. Consumer revenue in 2025 was 4,655 [S1].", sources);
    expect(wrong.segments[0]?.reasons.join()).toMatch(/numbers not in the cited source: 9100/);
    const offTopic = checkAnswer("The company plans to open offices in Lisbon soon. Consumer revenue was 4,655 [S1].", sources);
    expect(offTopic.segments[0]?.reasons).toContain("wording doesn't match the cited source");
  });

  it("an answer that only says the documents don't cover it has no supported sentence", () => {
    expect(checkAnswer("Your documents don't cover the capital of France.", sources).supportedCount).toBe(0);
  });

  describe("unlabelled list items take their lead-in line's labels", () => {
    const costs = new Map([
      [
        "S5",
        "| Component | Provider | Cost per minute |\n| --- | --- | --- |\n| Hearing (speech to text) | Sarvam | ₹0.49 |\n| Thinking (language model) | Gemini Flash | ₹0.12 |\n| Speaking (text to speech) | Sarvam | ₹0.30 |\n| Phone line | Exotel | ₹0.60 |",
      ],
      ["S6", "Calls are billed per minute, rounded up."],
    ]);

    it("a labelled bold lead-in covers the bullets under it", () => {
      const r = checkAnswer(
        [
          "**Breakdown per minute** [S5]",
          "",
          "- Hearing (speech to text), Sarvam: ₹0.49",
          "- Thinking (language model), Gemini Flash: ₹0.12",
          "- Speaking (text to speech), Sarvam: ₹0.30",
          "- Phone line, Exotel: ₹0.60",
        ].join("\n"),
        costs,
      );
      const items = r.segments.filter((s) => s.block === "list");
      expect(items).toHaveLength(4);
      expect(items.every((s) => s.supported === true && s.labels.join() === "S5")).toBe(true);
    });

    it("a bullet with a number that isn't in the lead-in's source is still flagged", () => {
      const r = checkAnswer("**Breakdown per minute** [S5]\n\n- Hearing (speech to text), Sarvam: ₹0.49\n- Phone line, Exotel: ₹0.95", costs);
      const items = r.segments.filter((s) => s.block === "list");
      expect(items.map((s) => s.supported)).toEqual([true, false]);
      expect(items[1]?.reasons.join()).toMatch(/numbers not in the cited source: 0\.95/);
    });

    it("without a labelled lead-in, bullets still cite no source; labels don't carry from an earlier list", () => {
      const noLead = checkAnswer("Breakdown per minute:\n\n- Hearing (speech to text), Sarvam: ₹0.49", costs);
      expect(noLead.segments.find((s) => s.block === "list")?.reasons).toEqual(["cites no source"]);

      const twoLists = checkAnswer(
        "**Breakdown per minute** [S5]\n\n- Hearing (speech to text), Sarvam: ₹0.49\n\nAlso:\n\n- Phone line, Exotel: ₹0.60",
        costs,
      );
      const items = twoLists.segments.filter((s) => s.block === "list");
      expect(items.map((s) => s.supported)).toEqual([true, false]);
      expect(items[1]?.reasons).toEqual(["cites no source"]);

      const sibling = checkAnswer("Costs:\n\n- Hearing (speech to text), Sarvam: ₹0.49 [S5]\n- Phone line, Exotel: ₹0.60", costs);
      expect(sibling.segments.filter((s) => s.block === "list").map((s) => s.supported)).toEqual([true, false]);
    });
  });
});
