/// <reference types="vitest/globals" />
import { partialSuccess } from "./partial-success.js";

describe("partialSuccess", () => {
  it("is unset when nothing was rejected", () => {
    expect(partialSuccess({ rejectedSpans: "", errorMessage: undefined })).toBe(
      undefined
    );
    expect(partialSuccess({ rejectedSpans: "0", errorMessage: "" })).toBe(
      undefined
    );
    expect(partialSuccess({ rejectedSpans: undefined })).toBe(undefined);
  });

  it("keeps a rejected count and its message", () => {
    expect(
      partialSuccess({ rejectedDataPoints: "3", errorMessage: "bad points" })
    ).toEqual({ rejectedDataPoints: "3", errorMessage: "bad points" });
  });

  it("keeps a warning message with nothing rejected", () => {
    expect(
      partialSuccess({ rejectedLogRecords: "", errorMessage: "truncated" })
    ).toEqual({ errorMessage: "truncated" });
  });
});
