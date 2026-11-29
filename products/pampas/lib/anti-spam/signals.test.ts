import { describe, expect, it } from "vitest";
import { spamSignals, DEFAULT_MIN_FILL_SECONDS } from "./signals";

const t0 = new Date("2026-08-22T12:00:00.000Z");
const at = (ms: number) => new Date(t0.getTime() + ms);
// A slow, honest submission: no honeypot value, 10s fill, no email answers.
const base = { hp: undefined, startedAt: t0, submittedAt: at(10_000), minFillSeconds: DEFAULT_MIN_FILL_SECONDS, emailAnswers: [] as string[] };

describe("spamSignals", () => {

  it("returns no reasons for a clean submission", () => {
    expect(spamSignals(base)).toEqual([]);
  });

  it("flags a non-empty honeypot value", () => {
    expect(spamSignals({ ...base, hp: "gotcha" })).toEqual(["honeypot"]);
  });

  it("treats an empty or absent honeypot as clean", () => {
    expect(spamSignals({ ...base, hp: "" })).toEqual([]);
    expect(spamSignals({ ...base, hp: undefined })).toEqual([]);
  });

  it("flags a submission faster than minFillSeconds", () => {
    expect(spamSignals({ ...base, submittedAt: at(2_900) })).toEqual(["fill_time"]);
  });

  it("does not flag a fill of exactly minFillSeconds", () => {
    expect(spamSignals({ ...base, submittedAt: at(3_000) })).toEqual([]);
  });

  it("honors a per-form minFillSeconds", () => {
    expect(spamSignals({ ...base, minFillSeconds: 10, submittedAt: at(9_999) })).toEqual(["fill_time"]);
    expect(spamSignals({ ...base, minFillSeconds: 10, submittedAt: at(10_000) })).toEqual([]);
  });

  it("flags a disposable email domain", () => {
    expect(spamSignals({ ...base, emailAnswers: ["ada@mailinator.com"] })).toEqual(["disposable_email"]);
  });

  it("matches disposable domains case-insensitively", () => {
    expect(spamSignals({ ...base, emailAnswers: ["Ada@MAILINATOR.COM"] })).toEqual(["disposable_email"]);
  });

  it("still flags a plus-addressed disposable email", () => {
    expect(spamSignals({ ...base, emailAnswers: ["x+y@mailinator.com"] })).toEqual(["disposable_email"]);
  });

  it("keeps regular domains clean", () => {
    expect(spamSignals({ ...base, emailAnswers: ["ada@example.com", "ops@codefox.ai"] })).toEqual([]);
  });

  it("ignores an email answer without a domain", () => {
    expect(spamSignals({ ...base, emailAnswers: ["not-an-email"] })).toEqual([]);
  });

  it("combines every tripped reason", () => {
    expect(spamSignals({ ...base, hp: "x", submittedAt: at(1_000), emailAnswers: ["a@mailinator.com"] }))
      .toEqual(["honeypot", "fill_time", "disposable_email"]);
  });
});
