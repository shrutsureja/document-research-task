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
});
