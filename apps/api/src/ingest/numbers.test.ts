import { describe, expect, it } from "vitest";
import { checkNumbers, extractNumbers } from "./numbers";

describe("extractNumbers", () => {
  it("normalises separators, currency, signs and decimals", () => {
    expect(extractNumbers("$1,120 and (4,210) or -3.50% then .5, 007")).toEqual(["1120", "4210", "3.5", "0.5", "7"]);
  });
});

describe("checkNumbers", () => {
  const pageText = "Segment 2024 2025\nConsumer 4,210 4,655\nEnterprise 6,980 7,402";
  const tableText = "| Segment | 2024 | 2025 |\n| Consumer | 4,210 | 4,655 |\n| Enterprise | 6,980 | 7,402 |";

  it("accepts a faithful transcription in a different number format", () => {
    const transcription = "| Segment | 2024 | 2025 |\n|---|---|---|\n| Consumer | 4210 | 4655 |\n| Enterprise | 6980 | 7402 |";
    expect(checkNumbers({ transcription, pageText, tableText })).toMatchObject({ ok: true, invented: [], dropped: [] });
  });

  it("rejects an invented or misread cell", () => {
    const transcription = "| 2024 | 2025 |\n| Consumer | 4,210 | 4,565 |\n| Enterprise | 6,980 | 7,402 |";
    const r = checkNumbers({ transcription, pageText, tableText });
    expect(r.ok).toBe(false);
    expect(r.invented).toEqual(["4565"]);
    expect(r.dropped).toEqual(["4655"]);
  });

  it("rejects a transcription that dropped table rows", () => {
    const r = checkNumbers({ transcription: "| 2024 | 2025 |\n| Consumer | 4,210 | 4,655 |", pageText, tableText });
    expect(r.ok).toBe(false);
    expect(r.dropped).toEqual(["6980", "7402"]);
  });
});
