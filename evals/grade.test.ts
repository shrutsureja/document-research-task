import { describe, expect, it } from "vitest";
import type { Message } from "@app/shared";
import type { Turn } from "./cases";
import { atCutoff, grade, mentions, sweepRow } from "./grade";

const DOC = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const docOf = (id: string): "annual-report" | "staff-handbook" | "other" =>
  id === DOC ? "annual-report" : id === OTHER ? "staff-handbook" : "other";

function message(over: Partial<Message>): Message {
  return {
    id: "00000000-0000-4000-8000-0000000000aa",
    role: "assistant",
    content: "",
    status: "complete",
    searchQuery: null,
    sources: [],
    segments: [],
    createdAt: "2026-12-13T00:00:00Z",
    ...over,
  };
}

function source(documentId: string, pageNo: number, similarity: number, cited = true): Message["sources"][number] {
  return {
    label: "S1",
    chunkId: "00000000-0000-4000-8000-0000000000bb",
    documentId,
    documentTitle: "x",
    versionNo: 1,
    pageNo,
    kind: "table",
    content: "text",
    similarity,
    cited,
  };
}

const tableTurn: Turn = {
  id: "t",
  group: "table",
  question: "What was Baltic revenue in 2025?",
  expect: { kind: "answer", doc: "annual-report", pages: [2], contains: ["112.5"] },
};
const refuseTurn: Turn = { id: "u", group: "scope", question: "q", expect: { kind: "refuse", notCiting: ["annual-report"] } };

describe("mentions", () => {
  it("matches whole numbers and ignores thousands separators", () => {
    expect(mentions("Revenue was 35,500 sq m", "35,500")).toBe(true);
    expect(mentions("Revenue was 35500", "35,500")).toBe(true);
    expect(mentions("There were 14 incidents", "4")).toBe(false);
    expect(mentions("In Q4 2025 there were 3", "4")).toBe(false);
    expect(mentions("It was 4.5 percent", "4")).toBe(false);
    expect(mentions("There were 4 incidents.", "4")).toBe(true);
    expect(mentions("Valid from 1 April 2026", "1 april 2026")).toBe(true);
  });
});

describe("grade", () => {
  it("passes a correct answer that cites the right page, and fails a wrong page or an unsupported unit", () => {
    const ok = grade(tableTurn, message({ content: "Baltic revenue was 112.5 [S1].", sources: [source(DOC, 2, 0.6)] }), docOf);
    expect(ok.pass).toBe(true);
    const wrongPage = grade(tableTurn, message({ content: "It was 112.5 [S1].", sources: [source(DOC, 1, 0.6)] }), docOf);
    expect(wrongPage.reasons).toEqual(["doesn't cite annual-report p2"]);
    const flagged = grade(
      tableTurn,
      message({
        content: "It was 112.5 [S1].",
        sources: [source(DOC, 2, 0.6)],
        segments: [{ text: "x", block: "paragraph", blockIndex: 0, supported: false, labels: [], reasons: [] }],
      }),
      docOf,
    );
    expect(flagged.reasons).toEqual(["1 unsupported unit(s)"]);
  });

  it("a refusal passes a scope question only if no out-of-scope document was even searched", () => {
    expect(grade(refuseTurn, message({ status: "refused", sources: [source(OTHER, 1, 0.2, false)] }), docOf).pass).toBe(true);
    expect(grade(refuseTurn, message({ status: "refused", sources: [source(DOC, 2, 0.2, false)] }), docOf).pass).toBe(false);
  });
});

describe("cutoff replay", () => {
  it("below the cutoff a turn becomes a gate 1 refusal; the sweep counts it", () => {
    const answered = grade(tableTurn, message({ content: "It was 112.5 [S1].", sources: [source(DOC, 2, 0.4)] }), docOf);
    const wrong = grade(refuseTurn, message({ content: "It was 9 [S1].", sources: [source(OTHER, 1, 0.2)] }), docOf);
    expect(atCutoff(answered, 0.3).pass).toBe(true);
    expect(atCutoff(answered, 0.5)).toMatchObject({ status: "refused", pass: false });
    expect(sweepRow([answered, wrong], 0)).toMatchObject({ correctAnswers: 1, wrongAnswers: 1 });
    expect(sweepRow([answered, wrong], 0.3)).toMatchObject({ correctAnswers: 1, wrongAnswers: 0, correctRefusals: 1 });
    expect(sweepRow([answered, wrong], 0.5)).toMatchObject({ correctAnswers: 0, wrongRefusals: 1, correctRefusals: 1 });
  });
});
