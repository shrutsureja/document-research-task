import { describe, expect, it } from "vitest";
import { sniffFileKind, UnsupportedFileError } from "./filetype";

describe("sniffFileKind", () => {
  it("detects a PDF by its header, whatever the name", () => {
    expect(sniffFileKind(Buffer.from("%PDF-1.7\n..."), "report.txt")).toBe("pdf");
    expect(sniffFileKind(Buffer.from("\n\n%PDF-1.4"), "x")).toBe("pdf");
  });

  it("accepts UTF-8 text and markdown by name", () => {
    expect(sniffFileKind(Buffer.from("héllo"), "notes.txt")).toBe("text");
    expect(sniffFileKind(Buffer.from("# Title"), "README.md")).toBe("markdown");
  });

  it("rejects a renamed binary, invalid UTF-8, other types and empty files", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(() => sniffFileKind(png, "fake.pdf")).toThrow(UnsupportedFileError);
    expect(() => sniffFileKind(png, "fake.pdf")).toThrow(/named \.pdf but isn't a PDF/);
    expect(() => sniffFileKind(png, "fake.txt")).toThrow(/binary/);
    expect(() => sniffFileKind(Buffer.from([0xc3, 0x28]), "bad.txt")).toThrow(/UTF-8/);
    expect(() => sniffFileKind(Buffer.from("a,b"), "data.csv")).toThrow(/Only PDF/);
    expect(() => sniffFileKind(Buffer.alloc(0), "empty.txt")).toThrow(/empty/);
  });
});
