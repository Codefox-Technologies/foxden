import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signCulpeoRequest } from "@codefox/shared/contracts/culpeo-fennec.ts";

/**
 * Culpeo's two doors on Fennec (FNC-550), with the service faked: each answers 503 while the pair secret is unset,
 * 401 for a bad or stale signature, 400 for a body the contract refuses, and otherwise hands the parsed request on.
 */
const SECRET = "culpeo-fennec-route-secret-0123456789abcdef";
let secret: string | undefined = SECRET;
vi.mock("@/config/env", () => ({
  env: () => ({ CULPEO_FENNEC_SECRET: secret }),
  features: { culpeoLink: () => Boolean(secret) },
}));
vi.mock("@/db/client", () => ({ db: {} }));
const findPeopleForCulpeo = vi.fn();
const leadFromCulpeoChat = vi.fn();
vi.mock("@/modules/integrations/culpeo/service", () => ({ findPeopleForCulpeo, leadFromCulpeoChat }));

const { POST: lookup } = await import("./lookup/route");
const { POST: lead } = await import("./lead/route");

let ip = 0;
const request = (path: string, body: unknown, opts: { key?: string; now?: () => Date; raw?: string } = {}) => {
  const raw = opts.raw ?? JSON.stringify(body);
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    body: raw,
    headers: { ...signCulpeoRequest(raw, opts.key ?? SECRET, opts.now), "x-forwarded-for": `10.7.0.${++ip}` },
  });
};

const LEAD = {
  conversationId: "6f1c0d3e-2b4a-4c8e-9a1f-0e2d3c4b5a69",
  conversationUrl: "https://agent.example.com/inbox?conversation=6f1c0d3e-2b4a-4c8e-9a1f-0e2d3c4b5a69",
  name: "Jane Mokoena",
  email: "Jane@Acme.test",
  company: null,
  message: "Do you ship to Durban?",
  staffEmail: "hugo@codefox.test",
};

beforeEach(() => {
  secret = SECRET;
  findPeopleForCulpeo.mockReset().mockResolvedValue([]);
  leadFromCulpeoChat.mockReset().mockResolvedValue({ leadId: "lead_1", contactId: "ct_1", url: "https://crm.example.com/leads/lead_1", created: true });
});

describe.each([
  ["lookup", () => lookup, "/api/integrations/culpeo/lookup", { email: "jane@acme.test" }],
  ["lead", () => lead, "/api/integrations/culpeo/lead", LEAD],
] as const)("the %s door", (_name, route, path, body) => {
  it("answers 503 while the pair secret is unset", async () => {
    secret = undefined;
    expect((await route()(request(path, body))).status).toBe(503);
  });

  it("refuses a signature made with another secret", async () => {
    const res = await route()(request(path, body, { key: "another-secret-0123456789abcdef0123456789" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "bad_signature" });
  });

  it("refuses a replay older than the 300 s window", async () => {
    const res = await route()(request(path, body, { now: () => new Date(Date.now() - 301_000) }));
    expect(await res.json()).toEqual({ error: "stale_request" });
  });

  it("refuses a body that is not JSON", async () => {
    expect((await route()(request(path, null, { raw: "{nope" }))).status).toBe(400);
  });
});

describe("the lookup", () => {
  it("asks by the email, trimmed and lower-cased, and answers the matches", async () => {
    const match = { contactId: "ct_1", name: "Jane Mokoena", company: "Acme", companyId: "co_1", deal: { title: "Acme fleet", stage: "Proposal" }, lead: null,
      url: "https://crm.example.com/deals/dl_1" };
    findPeopleForCulpeo.mockResolvedValue([match]);
    const res = await lookup(request("/api/integrations/culpeo/lookup", { email: " Jane@Acme.test " }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ matches: [match] });
    expect(findPeopleForCulpeo).toHaveBeenCalledWith({}, "jane@acme.test");
  });

  it("refuses an address that is not one", async () => {
    expect((await lookup(request("/api/integrations/culpeo/lookup", { email: "jane" }))).status).toBe(400);
    expect(findPeopleForCulpeo).not.toHaveBeenCalled();
  });
});

describe("the lead", () => {
  it("hands the parsed request on and answers the lead", async () => {
    const res = await lead(request("/api/integrations/culpeo/lead", LEAD));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ leadId: "lead_1", contactId: "ct_1", url: "https://crm.example.com/leads/lead_1", created: true });
    expect(leadFromCulpeoChat).toHaveBeenCalledWith({}, { ...LEAD, email: "jane@acme.test" });
  });

  it("refuses a conversation link that is not http(s): it is drawn as a link on the timeline", async () => {
    const res = await lead(request("/api/integrations/culpeo/lead", { ...LEAD, conversationUrl: "javascript:alert(1)" }));
    expect(res.status).toBe(400);
    expect(leadFromCulpeoChat).not.toHaveBeenCalled();
  });
});
