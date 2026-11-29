import { describe, expect, it } from "vitest";
import { redactInstruction } from "./instruction-receipt";

const token = "A".repeat(43);
describe("9Z A2 structural instruction redaction", () => {
  it("marks repeated malformed tokens and omits an invalid known status", () => {
    const url = `https://cape.test/api/voice/dial-action?${Array(6).fill("t=e").join("&")}`;
    const body = Buffer.from("DialCallStatus=e");
    const safe = redactInstruction(url, body, true);
    expect(safe.url).toBe("https://cape.test/api/voice/dial-action?" + Array(6).fill("t=[redacted]").join("&"));
    expect(safe.rawBody).toEqual(Buffer.alloc(0));
    expect(safe.candidateTokenHashes).toEqual([]);
    expect(safe.redaction.tokenHashes).toEqual([]);
  });
  it("omits formerly retained malformed known values and deduplicates encoded token candidates", () => {
    const url = `https://cape.test/api/voice/dial-action?x=%2f&%74=%41${token.slice(1)}&t=${token}`;
    const body = Buffer.concat([Buffer.from(`AccountSid=%2f+%ZZ&CallSid=pre%3A%41${token.slice(1)}%3Apost&%41${token.slice(1)}=name-reflection&DialCallStatus=`), Buffer.from([0xff])]);
    const safe = redactInstruction(url, body, true);
    expect(safe.url).toBe("https://cape.test/api/voice/dial-action?t=[redacted]&t=[redacted]");
    // Round26 policy change: all three formerly retained values are invalid.
    // Malformed UTF-8 and arbitrary escapes no longer qualify for preservation.
    expect(safe.rawBody).toEqual(Buffer.alloc(0));
    expect(safe.candidateTokenHashes).toHaveLength(1);
    expect(safe.redaction.tokenHashes).toEqual([]);
    expect(safe.rawBody.length).toBeLessThanOrEqual(body.length);
    expect(safe.url.length).toBeLessThanOrEqual(url.length);
  });
  it("bounds distinct credential candidates before persistence", () => {
    const query = Array.from({ length: 129 }, (_, i) => `t=${String(i).padStart(43, "A")}`).join("&");
    expect(() => redactInstruction(`https://cape.test/?${query}`, Buffer.from("Echo=e"), true)).toThrow("instruction_redaction_limit");
  });
});

describe("rulings 27/28 receipt allowlist", () => {
  const receipt = (body: string, query = `t=${token}`, form = true) =>
    redactInstruction(`https://cape.test/api/voice/dial-action?${query}`, Buffer.from(body), form);
  it("omits arbitrary unknown values irrespective of their representation", () => {
    for (const body of ["Echo=arbitrary-opaque-content", `Echo=${token}`, `Echo=%41${token.slice(1)}`,
      `Echo=%2541${token.slice(1)}`, `Echo=${token.slice(0, 21)}&Echo=${token.slice(21)}`,
      `Echo=${Buffer.from(token).toString("base64")}`]) {
      const safe = receipt(body);
      expect(safe.rawBody.toString()).toBe("");
      expect(safe.redaction.fieldPolicy).toMatchObject({ omittedBody: { fieldCount: body.split("&").length, byteSize: Buffer.byteLength(body.replaceAll("&", "")) } });
    }
  });
  it("keeps only aggregate counts and raw sizes for unknown body and query fields", () => {
    const name = Buffer.from(token).toString("base64");
    const safe = receipt(`${name}=opaque-value`, `t=${token}&Echo=%2541${token.slice(1)}`);
    expect(safe.rawBody.toString()).toBe("");
    expect(safe.url).toBe("https://cape.test/api/voice/dial-action?t=[redacted]");
    expect(JSON.stringify(safe.redaction)).not.toContain(name);
    expect(JSON.stringify(safe.redaction)).not.toContain("opaque-value");
    expect(safe.redaction.fieldPolicy).toEqual({ id: "twilio-dial-action-v2", omittedFields: "count-and-total-bytes",
      byteSizeBasis: "raw-field-terms-without-separators",
      omittedBody: { fieldCount: 1, byteSize: Buffer.byteLength(`${name}=opaque-value`) },
      omittedQuery: { fieldCount: 2, byteSize: Buffer.byteLength(`t=${token}Echo=%2541${token.slice(1)}`) } });
  });
  it("retains valid scalar fields while explicitly labelling omitted evidence", () => {
    for (const [i, status] of ["answered", "completed", "busy", "no-answer", "failed", "canceled"].entries()) {
      const body = `AccountSid=AC${"0".repeat(32)}&CallSid=CA${"a".repeat(32)}&DialCallStatus=${status}&DialCallDuration=${i % 2 ? "2147483647" : "0"}`;
      const safe = receipt(body + "&Unknown=opaque");
      expect(safe.rawBody.toString()).toBe(body);
      expect(safe.redaction.fieldPolicy).toMatchObject({ id: "twilio-dial-action-v2", omittedFields: "count-and-total-bytes",
        omittedBody: { fieldCount: 1, byteSize: 14 }, omittedQuery: { fieldCount: 1, byteSize: 45 } });
    }
  });
  it("provides no content correlation for same-sized unknown fields or their ordering", () => {
    const a = receipt("Echo=x&Other=y"), b = receipt("Other=z&Echo=w");
    expect(a.redaction.fieldPolicy).toEqual(b.redaction.fieldPolicy);
    expect(a.redaction.fieldPolicy).toEqual({ id: "twilio-dial-action-v2", omittedFields: "count-and-total-bytes",
      byteSizeBasis: "raw-field-terms-without-separators", omittedBody: { fieldCount: 2, byteSize: 13 },
      omittedQuery: { fieldCount: 1, byteSize: 45 } });
  });
  it("counts raw bytes rather than decoded characters and ignores empty separators", () => {
    const body = Buffer.concat([Buffer.from("&&Echo=é&Other=%C3%A9&flag&Bad="), Buffer.from([0xff]), Buffer.from("&&")]);
    const safe = redactInstruction("https://cape.test/?&Echo=é&Other=%C3%A9&", body, true);
    expect(safe.rawBody).toEqual(Buffer.alloc(0));
    expect(safe.redaction.fieldPolicy).toEqual({ id: "twilio-dial-action-v2", omittedFields: "count-and-total-bytes",
      byteSizeBasis: "raw-field-terms-without-separators", omittedBody: { fieldCount: 4, byteSize: 28 },
      omittedQuery: { fieldCount: 2, byteSize: 19 } });
  });
  it("records only original byte size for an unsupported body", () => {
    const body = JSON.stringify({ Echo: Buffer.from(token).toString("base64") });
    const safe = receipt(body, undefined, false);
    expect(safe.rawBody.toString()).toBe("");
    expect(safe.redaction.fieldPolicy).toEqual({ id: "twilio-dial-action-v2", omittedFields: "count-and-total-bytes",
      byteSizeBasis: "raw-field-terms-without-separators", omittedBody: { fieldCount: 0, byteSize: 0 },
      omittedQuery: { fieldCount: 1, byteSize: 45 }, opaqueBodyBytes: Buffer.byteLength(body) });
  });
});

describe("round26 typed receipt projection", () => {
  const receipt = (body: string) => redactInstruction("https://cape.test/", Buffer.from(body), true);
  it.each([
    "AccountSid=ACinvalid", "CallSid=CAinvalid", "DialCallStatus=invented",
    "DialCallDuration=", "DialCallDuration=-1", "DialCallDuration=01", "DialCallDuration=2147483648",
    "DialCallDuration=%2B1", "DialCallDuration=1.0", "DialCallDuration=1e2", "DialCallDuration=1%0A",
    `AccountSid=AC${"0".repeat(32)}%0A`, `CallSid=CA${"0".repeat(32)}%0D%0A`,
    `AccountSid=AC${"0".repeat(32)}&%41ccountSid=AC${"0".repeat(32)}`,
    `CallSid=CA${"0".repeat(32)}&CallSid=CA${"1".repeat(32)}`,
    "DialCallStatus=answered&DialCallStatus=completed", "DialCallDuration=0&DialCallDuration=1",
  ])("omits every malformed or repeated known occurrence: %s", body => {
    const safe = receipt(body);
    expect(safe.rawBody.toString()).toBe("");
    expect(safe.redaction.fieldPolicy).toMatchObject({ omittedBody: { fieldCount: body.split("&").length,
      byteSize: Buffer.byteLength(body.replaceAll("&", "")) } });
  });
  it("canonicalises names but preserves valid retained value bytes", () => {
    const value = `C%41${"aB".repeat(16)}`;
    expect(receipt(`%43allSid=${value}&DialCallStatus=%61nswered&DialCallDuration=%30`).rawBody.toString())
      .toBe(`CallSid=${value}&DialCallStatus=%61nswered&DialCallDuration=%30`);
  });
});
