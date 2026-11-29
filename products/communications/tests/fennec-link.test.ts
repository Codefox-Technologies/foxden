import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyCulpeoRequest, type CulpeoMatch } from "@codefox/shared/contracts/culpeo-fennec.ts";
import type { StaffUser } from "@/lib/auth/types";
import type { ConversationDetail } from "@/lib/client/types";
import type { Database } from "@/lib/db/client";

/**
 * Culpeo and Fennec know each other's people (FNC-550): what the conversation panel draws in each state, and what
 * this server sends Fennec (signed, never from the browser) when it asks and when a person presses "Add as a lead".
 */
const SECRET = "culpeo-fennec-unit-secret-0123456789abcdef0";
let peer: { origin: string; secret: string } | null = { origin: "https://crm.example.com", secret: SECRET };
vi.mock("@/lib/config", () => ({
  config: () => ({ BASE_URL: "https://agent.example.com" }),
  fennecPeer: () => peer,
}));
let conversation: Partial<ConversationDetail> = {};
vi.mock("@/lib/domain/staff", () => ({ getConversation: vi.fn(async () => conversation) }));

const { addLeadInFennec, fennecViewFor, libraryClientSpaceUrl } = await import("@/lib/fennec");
const { FennecPersonView, fennecLine } = await import("@/components/FennecPerson");

const ID = "6f1c0d3e-2b4a-4c8e-9a1f-0e2d3c4b5a69";
const actor: StaffUser = { id: "11111111-1111-4111-8111-111111111111", email: "hugo@acme.test", name: "Hugo", role: "member", status: "active" };
const match = (over: Partial<CulpeoMatch> = {}): CulpeoMatch => ({
  contactId: "ct_1", name: "Jane Mokoena", company: "Acme", deal: { title: "Acme fleet", stage: "Proposal" }, lead: null,
  url: "https://crm.example.com/deals/dl_1", ...over,
});

/** A Fennec that checks the signature, records what it was sent, and answers `reply`. */
function fennec(reply: unknown, status = 200) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const raw = String(init!.body);
    expect(verifyCulpeoRequest({ rawBody: raw, headers: new Headers(init!.headers as Record<string, string>), secret: SECRET })).toEqual({ ok: true });
    sent.push({ url: String(url), body: JSON.parse(raw) });
    return new Response(JSON.stringify(reply), { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, sent };
}

const executed: string[] = [];
const db = {
  execute: vi.fn(async (query: { queryChunks?: unknown[] }) => {
    const text = JSON.stringify(query);
    executed.push(text);
    return text.includes("from messages") ? [{ body: "Do you ship to Durban?" }] : [];
  }),
} as unknown as Database;

beforeEach(() => {
  vi.stubEnv("LIBRARY_ORIGIN", "https://library.example.com");
  peer = { origin: "https://crm.example.com", secret: SECRET };
  conversation = { id: ID, contactName: "Jane Mokoena", contactEmail: "jane@acme.test", channel: "web" };
  executed.length = 0;
});

afterEach(() => vi.unstubAllEnvs());

describe("asking Fennec who the visitor is", () => {
  it("asks nothing while unpaired, or with no email to ask by", async () => {
    const { fetchImpl } = fennec({ matches: [] });
    peer = null;
    expect(await fennecViewFor(db, actor, ID, { fetchImpl })).toEqual({ state: "off" });
    peer = { origin: "https://crm.example.com", secret: SECRET };
    conversation = { ...conversation, contactEmail: null };
    expect(await fennecViewFor(db, actor, ID, { fetchImpl })).toEqual({ state: "off" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("asks by the email, signed, and says a web chat's email is unverified", async () => {
    const { fetchImpl, sent } = fennec({ matches: [match()] });
    expect(await fennecViewFor(db, actor, ID, { fetchImpl })).toEqual({ state: "known", matches: [{ ...match(), libraryUrl: null }], unverified: true });
    expect(sent).toEqual([{ url: "https://crm.example.com/api/integrations/culpeo/lookup", body: { email: "jane@acme.test" } }]);
  });

  it("never links off Fennec's origin, whatever the answer said", async () => {
    const { fetchImpl } = fennec({ matches: [match({ url: "https://evil.example.net/deals/dl_1" })] });
    const view = await fennecViewFor(db, actor, ID, { fetchImpl });
    expect(view.state === "known" && view.matches[0]!.url).toBe("https://crm.example.com/contacts/ct_1");
  });

  it("builds the client space link from Library's origin and the company id, never from the answer", async () => {
    const { fetchImpl } = fennec({ matches: [match({ companyId: "co_1" }), match({ contactId: "ct_2", companyId: null, company: null })] });
    const view = await fennecViewFor(db, actor, ID, { fetchImpl });
    expect(view.state === "known" && view.matches.map((m) => m.libraryUrl)).toEqual(["https://library.example.com/clients/co_1", null]);
  });

  it("reads a refusal, an outage or a strange answer as Fennec not answering", async () => {
    expect(await fennecViewFor(db, actor, ID, fennec({ error: "bad_signature" }, 401))).toEqual({ state: "unreachable" });
    expect(await fennecViewFor(db, actor, ID, fennec({ nonsense: true }))).toEqual({ state: "unreachable" });
    const down = vi.fn(async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await fennecViewFor(db, actor, ID, { fetchImpl: down })).toEqual({ state: "unreachable" });
  });
});

describe("the Vulpes client space link", () => {
  it("is Library's client space for the company, with the id encoded", () => {
    expect(libraryClientSpaceUrl("co_1", { LIBRARY_ORIGIN: "https://library.example.com/" })).toBe("https://library.example.com/clients/co_1");
    expect(libraryClientSpaceUrl("a/b?c", { CODEFOX_APEX: "example.com" })).toBe("https://library.example.com/clients/a%2Fb%3Fc");
  });

  it("is null without a company id, or without an http(s) Library origin", () => {
    expect(libraryClientSpaceUrl(null, { LIBRARY_ORIGIN: "https://library.example.com" })).toBeNull();
    expect(libraryClientSpaceUrl(undefined, { LIBRARY_ORIGIN: "https://library.example.com" })).toBeNull();
    expect(libraryClientSpaceUrl("co_1", {})).toBeNull();
    expect(libraryClientSpaceUrl("co_1", { LIBRARY_ORIGIN: "javascript:alert(1)" })).toBeNull();
  });
});

describe("Add as a lead", () => {
  const LEAD = { leadId: "lead_1", contactId: "ct_1", url: "https://crm.example.com/leads/lead_1", created: true };

  it("sends the visitor, their first message, a link back and the presser's email, and audits it", async () => {
    const { fetchImpl, sent } = fennec(LEAD);
    expect(await addLeadInFennec(db, actor, ID, { fetchImpl })).toEqual(LEAD);
    expect(sent).toEqual([{ url: "https://crm.example.com/api/integrations/culpeo/lead", body: {
      conversationId: ID, conversationUrl: `https://agent.example.com/inbox?conversation=${ID}`, name: "Jane Mokoena",
      email: "jane@acme.test", company: null, message: "Do you ship to Durban?", staffEmail: "hugo@acme.test",
    } }]);
    expect(executed.some((q) => q.includes("fennec_lead_added"))).toBe(true);
  });

  it("refuses while unpaired or with no email, and says so when Fennec does not answer", async () => {
    peer = null;
    await expect(addLeadInFennec(db, actor, ID, fennec(LEAD))).rejects.toMatchObject({ code: "fennec_not_paired" });
    peer = { origin: "https://crm.example.com", secret: SECRET };
    conversation = { ...conversation, contactEmail: null };
    await expect(addLeadInFennec(db, actor, ID, fennec(LEAD))).rejects.toMatchObject({ code: "fennec_no_email" });
    conversation = { ...conversation, contactEmail: "jane@acme.test" };
    await expect(addLeadInFennec(db, actor, ID, fennec({}, 503))).rejects.toMatchObject({ code: "fennec_unreachable" });
    expect(executed.some((q) => q.includes("fennec_lead_added"))).toBe(false);
  });
});

describe("the panel's Fennec section", () => {
  const render = (view: Parameters<typeof FennecPersonView>[0]["view"], added: Parameters<typeof FennecPersonView>[0]["added"] = null) =>
    renderToStaticMarkup(createElement(FennecPersonView, { view, added, pending: false, add() {} }));

  it("draws nothing while unpaired, with no email, or before the answer", () => {
    expect(render({ state: "off" })).toBe("");
    expect(render(null)).toBe("");
  });

  it("is one quiet line when Fennec does not answer", () => {
    const html = render({ state: "unreachable" });
    expect(html).toContain("Fennec did not answer.");
    expect(html).not.toContain("Add as a lead");
  });

  it("names one person: company, where they stand, linking the record in Fennec's window, and says the email is unverified", () => {
    const html = render({ state: "known", matches: [{ ...match(), libraryUrl: null }], unverified: true });
    expect(html).toContain("In Fennec: ");
    expect(html).toContain('href="https://crm.example.com/deals/dl_1" target="fennec-contact" rel="noopener noreferrer">Acme, at Proposal</a>');
    expect(html).toContain("Matched on an email the visitor gave, not verified");
  });

  it("links the company's client space in Vulpes beside the record, only when there is one", () => {
    const withLink = render({ state: "known", matches: [{ ...match(), libraryUrl: "https://library.example.com/clients/co_1" }], unverified: false });
    expect(withLink).toContain('href="https://library.example.com/clients/co_1" target="_blank" rel="noopener noreferrer">Open in Vulpes</a>');
    expect(render({ state: "known", matches: [{ ...match(), libraryUrl: null }], unverified: false })).not.toContain("Open in Vulpes");
  });

  it("says a lead's stage, or just the person, when there is no open deal", () => {
    expect(fennecLine(match({ deal: null, lead: { status: "New" } }))).toBe("Acme, a lead at New");
    expect(fennecLine(match({ deal: null, company: null }))).toBe("Jane Mokoena");
  });

  it("offers several people as a choice, never a guess", () => {
    const html = render({ state: "known", matches: [{ ...match(), libraryUrl: null }, { ...match({ contactId: "ct_2", name: "Sipho Dube", url: "https://crm.example.com/contacts/ct_2", deal: null }), libraryUrl: null }], unverified: false });
    expect(html).toContain("2 people in Fennec with this email. Pick one:");
    expect(html).toContain("Sipho Dube: Acme");
    expect(html).not.toContain("In Fennec: ");
    expect(html).not.toContain("not verified");
  });

  it("offers Add as a lead, with Fennec's mark, when Fennec has nobody", () => {
    const html = render({ state: "known", matches: [], unverified: true });
    expect(html).toMatch(/<button type="button" class="fx-btn fx-btn-sm"><img[^>]*>Add as a lead<\/button>/);
    expect(html).not.toContain("not verified");
  });

  it("links the lead once added, saying whether it was already there", () => {
    const view = { state: "known" as const, matches: [], unverified: true };
    expect(render(view, { leadId: "lead_1", contactId: "ct_1", url: "https://crm.example.com/leads/lead_1", created: true })).toContain("Added. Open the lead");
    expect(render(view, { leadId: "lead_1", contactId: "ct_1", url: "https://crm.example.com/leads/lead_1", created: false })).toContain("Already a lead. Open it");
  });
});
