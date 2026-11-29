import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { signContactLookup, verifyContactLookup } from "../src/contracts/contact-lookup.ts";
import {
  CULPEO_LEAD_PATH,
  CULPEO_LOOKUP_MAX_MATCHES,
  CULPEO_LOOKUP_PATH,
  culpeoLeadRequestSchema,
  culpeoLookupRequestSchema,
  culpeoLookupResponseSchema,
  culpeoMatchSchema,
  signCulpeoRequest,
  verifyCulpeoRequest,
} from "../src/contracts/culpeo-fennec.ts";

/**
 * Culpeo → Fennec (FNC-550): Culpeo asks who a visitor is, and opens a lead from a conversation, over Cape's signed
 * door (`${timestamp}.${body}`, 300 s skew). One zod definition both products import; this reads both ends' files so
 * neither grows a copy.
 */
const SECRET = "culpeo-fennec-contract-secret-0123456789ab";
const NOW = new Date("2026-11-17T09:00:00Z");
const at = (seconds: number) => () => new Date(NOW.getTime() + seconds * 1000);
const verify = (rawBody: string, headers: Record<string, string>, opts: { secret?: string; now?: () => Date } = {}) =>
  verifyCulpeoRequest({ rawBody, headers: new Headers(headers), secret: opts.secret ?? SECRET, now: opts.now ?? at(0) });

describe("the signature", () => {
  const body = JSON.stringify({ email: "jane@acme.test" });
  const headers = signCulpeoRequest(body, SECRET, at(0));

  it("is Cape's door, imported rather than copied", () => {
    expect(signCulpeoRequest).toBe(signContactLookup);
    expect(verifyCulpeoRequest).toBe(verifyContactLookup);
  });

  it("verifies its own request", () => {
    expect(verify(body, headers)).toEqual({ ok: true });
  });

  it("refuses another secret, and a body changed after signing", () => {
    expect(verify(body, headers, { secret: "another-secret-0123456789abcdef01234567" })).toEqual({ ok: false, code: "bad_signature" });
    expect(verify(JSON.stringify({ email: "someone-else@acme.test" }), headers)).toEqual({ ok: false, code: "bad_signature" });
  });

  it("refuses a replay past the 300 s window either way, and a request with no timestamp", () => {
    expect(verify(body, headers, { now: at(300) })).toEqual({ ok: true });
    expect(verify(body, headers, { now: at(301) })).toEqual({ ok: false, code: "stale_request" });
    expect(verify(body, headers, { now: at(-301) })).toEqual({ ok: false, code: "stale_request" });
    const { "x-codefox-timestamp": _gone, ...bare } = headers as Record<string, string>;
    expect(verify(body, bare)).toEqual({ ok: false, code: "bad_timestamp" });
  });

  it("refuses a timestamp moved to fit the window: it is inside the signature", () => {
    const moved = { ...headers, "x-codefox-timestamp": String(Math.floor(NOW.getTime() / 1000) + 10) };
    expect(verify(body, moved, { now: at(10) })).toEqual({ ok: false, code: "bad_signature" });
  });
});

describe("the schemas", () => {
  it("are on Fennec's integration paths", () => {
    expect(CULPEO_LOOKUP_PATH).toBe("/api/integrations/culpeo/lookup");
    expect(CULPEO_LEAD_PATH).toBe("/api/integrations/culpeo/lead");
  });

  it("reads an email trimmed and lower-cased, and refuses what is not one", () => {
    expect(culpeoLookupRequestSchema.parse({ email: " Jane@Acme.TEST " })).toEqual({ email: "jane@acme.test" });
    expect(culpeoLookupRequestSchema.safeParse({ email: "jane" }).success).toBe(false);
  });

  it("caps the answer at five people", () => {
    const one = { contactId: "ct_1", name: "Jane", company: null, deal: null, lead: null, url: "https://crm.example.com/contacts/ct_1" };
    expect(culpeoLookupResponseSchema.safeParse({ matches: Array(CULPEO_LOOKUP_MAX_MATCHES).fill(one) }).success).toBe(true);
    expect(culpeoLookupResponseSchema.safeParse({ matches: Array(CULPEO_LOOKUP_MAX_MATCHES + 1).fill(one) }).success).toBe(false);
  });

  it("carries the company id when Fennec sends one, and tolerates it missing or null (older Fennec, no company)", () => {
    const one = { contactId: "ct_1", name: "Jane", company: "Acme", deal: null, lead: null, url: "https://crm.example.com/contacts/ct_1" };
    expect(culpeoMatchSchema.parse({ ...one, companyId: "co_1" }).companyId).toBe("co_1");
    expect(culpeoMatchSchema.safeParse(one).success).toBe(true);
    expect(culpeoMatchSchema.safeParse({ ...one, companyId: null }).success).toBe(true);
    expect(culpeoMatchSchema.safeParse({ ...one, companyId: "Acme Ltd" }).success).toBe(false);
  });

  it("is not strict: an older consumer's schema, without the company id, still reads a newer Fennec's answer", () => {
    const older = culpeoMatchSchema.omit({ companyId: true });
    const sent = { contactId: "ct_1", name: "Jane", company: "Acme", companyId: "co_1", deal: null, lead: null, url: "https://crm.example.com/contacts/ct_1" };
    const parsed = older.safeParse(sent);
    expect(parsed.success).toBe(true);
    expect(parsed.success && "companyId" in parsed.data).toBe(false);
  });

  it("refuses a record link that is not http(s), and a prose contact id", () => {
    const one = { contactId: "ct_1", name: "Jane", company: null, deal: null, lead: null, url: "javascript:alert(1)" };
    expect(culpeoLookupResponseSchema.safeParse({ matches: [one] }).success).toBe(false);
    expect(culpeoLookupResponseSchema.safeParse({ matches: [{ ...one, url: "https://x.test", contactId: "Jane called" }] }).success).toBe(false);
  });

  it("takes a lead with a link back to the conversation, never a script", () => {
    const lead = {
      conversationId: "6f1c0d3e-2b4a-4c8e-9a1f-0e2d3c4b5a69", conversationUrl: "https://agent.example.com/inbox?conversation=6f1c",
      name: "Jane", email: "jane@acme.test", company: null, message: "Hello", staffEmail: null,
    };
    expect(culpeoLeadRequestSchema.safeParse(lead).success).toBe(true);
    expect(culpeoLeadRequestSchema.safeParse({ ...lead, conversationUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(culpeoLeadRequestSchema.safeParse({ ...lead, message: "x".repeat(5001) }).success).toBe(false);
  });
});

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (file: string): string | null => {
  const path = resolve(REPO, file);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
};

describe("Culpeo → Fennec: one contract, imported at both ends", () => {
  it.each([
    ["products/crm/src/app/api/integrations/culpeo/lookup/route.ts", ["culpeoLookupRequestSchema", "culpeoLookupResponseSchema"]],
    ["products/crm/src/app/api/integrations/culpeo/lead/route.ts", ["culpeoLeadRequestSchema", "culpeoLeadResponseSchema"]],
  ])("%s verifies the signature and answers with the shared schemas", (file, names) => {
    const src = read(file);
    if (src === null) return;
    expect(src).toMatch(/\bverifyCulpeoRequest\s*\(/);
    for (const name of names) expect(src).toContain(name);
    expect(src).not.toMatch(/\bz\s*\.\s*object\s*\(/);
  });

  it("Culpeo signs with the shared helper and parses Fennec's answers with the shared schemas", () => {
    const src = read("products/communications/lib/fennec.ts");
    if (src === null) return;
    expect(src).toMatch(/\bsignCulpeoRequest\s*\(/);
    expect(src).toContain("culpeoLookupResponseSchema");
    expect(src).toContain("culpeoLeadResponseSchema");
    expect(src).not.toMatch(/\bz\s*\.\s*object\s*\(/);
  });
});
