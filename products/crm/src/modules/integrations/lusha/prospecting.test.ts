import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmReadLayer, CrmWriteLayer } from "@/mcp/server";
import contract from "@/mcp/mcp-contract.json";
import { ToolRegistry } from "@/mcp/registry";
import { registerContactReads, registerContactWrites } from "@/mcp/tools/contacts";
import { getAccountUsage, revealProspects, searchProspects } from "./client";
import { mapLushaToContactPatch } from "./mapping";
import { readinessOf } from "./source";

const key = vi.hoisted(() => ({ value: "k" as string | undefined }));
vi.mock("@/config/env", async (original) => ({
  ...(await original<typeof import("@/config/env")>()),
  env: () => ({ LUSHA_API_KEY: key.value }),
}));

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  key.value = "k";
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const answers = (status: number, body: unknown) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]!;
  return { url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

/** The shape of a real answer, with invented people. */
const preview = {
  id: "v1.aaBBcc-dd_EE",
  firstName: "Naledi",
  lastName: "Okafor",
  jobTitle: { title: "Chief Financial Officer", departments: ["Finance"], seniority: "c-suite" },
  company: { id: "v1.zzYYxx", name: "Fernhill Pumps", domain: "fernhill.example" },
  location: { country: "South Africa", city: "Durban" },
  has: ["firstName", "lastName", "jobTitle", "company", "emails", "phones"],
  canReveal: [
    { field: "emails", credits: 1, source: "lusha", availability: "available" },
    { field: "phones", credits: 5, source: "lusha", availability: "available" },
  ],
};
const found = (...results: unknown[]) => ({
  requestId: "r1",
  pagination: { page: 0, size: 40, total: 1903 },
  results,
  billing: { creditsCharged: 2, resultsReturned: results.length },
});

describe("searchProspects", () => {
  it("sends v3's names for every filter, titles as they matched before, and the open top size without a max", async () => {
    answers(200, found(preview));
    await searchProspects({
      jobTitles: ["CFO"],
      seniority: [9, 10],
      departments: ["Finance"],
      locations: ["South Africa"],
      industries: ["Manufacturing"],
      companySizes: [{ min: 51, max: 200 }, { min: 100001, max: 100000000 }],
      companyDomains: ["fernhill.example"],
      companyLocations: ["South Africa", "United Kingdom"],
      maxPerCompany: 2,
      onlyWithMobile: true,
      onlyWithWorkEmail: true,
    });
    expect(sent()).toEqual({
      url: "https://api.lusha.com/v3/contacts/prospecting",
      body: {
        pagination: { page: 0, size: 40 },
        filters: {
          contacts: {
            include: {
              jobTitles: ["CFO"],
              jobTitlesMatchType: "contains",
              seniorityIds: [9, 10],
              departments: ["Finance"],
              locations: [{ country: "South Africa" }],
              existingDataPoints: ["mobile_phone", "work_email"],
              existingDataPointsCondition: "and",
            },
          },
          companies: {
            include: {
              industriesLabels: ["Manufacturing"],
              sizes: [{ min: 51, max: 200 }, { min: 100001 }],
              domains: ["fernhill.example"],
              locations: [{ country: "South Africa" }, { country: "United Kingdom" }],
            },
          },
        },
        options: { maxContactsPerCompany: 2 },
      },
    });
  });

  it("answers with the names callers read, and says nothing about a mobile it does not know of", async () => {
    answers(200, found(preview));
    const out = await searchProspects({ seniority: [9] });
    expect(JSON.parse(JSON.stringify(out))).toEqual({
      ok: true,
      requestId: "r1",
      total: 1903,
      page: 0,
      creditsCharged: 2,
      candidates: [
        {
          contactId: "v1.aaBBcc-dd_EE",
          name: "Naledi Okafor",
          jobTitle: "Chief Financial Officer",
          companyName: "Fernhill Pumps",
          fqdn: "fernhill.example",
          hasEmails: true,
          hasPhones: true,
        },
      ],
    });
  });

  it("knows a mobile when the search asked for one, and knows there is none where there is no phone", async () => {
    answers(200, found(preview));
    expect(await searchProspects({ seniority: [9], onlyWithMobile: true })).toMatchObject({
      candidates: [{ hasMobilePhone: true, hasWorkEmail: undefined }],
    });
    expect(sent().body.filters.contacts.include).toEqual({ seniorityIds: [9], existingDataPoints: ["mobile_phone"] });
    answers(200, found({ ...preview, has: ["firstName"], canReveal: [{ field: "phones", credits: 8, source: "waterfall" }] }));
    expect(await searchProspects({ seniority: [9] })).toMatchObject({
      candidates: [{ hasPhones: false, hasMobilePhone: false, hasEmails: false, hasWorkEmail: false }],
    });
  });
});

describe("an answer it cannot read", () => {
  it("is a failure, never nobody found", async () => {
    answers(200, {});
    expect(await searchProspects({ seniority: [9] })).toMatchObject({ ok: false, reason: "error" });
    expect(await revealProspects(["v1.a"])).toMatchObject({ ok: false, reason: "error" });
  });

  it("does not repeat a search whose connection dropped, which may have charged", async () => {
    fetchMock.mockRejectedValue(new Error("socket hang up"));
    expect(await searchProspects({ seniority: [9] })).toMatchObject({ ok: false, reason: "error" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("revealProspects", () => {
  it("reveals by id alone with Data Waterfall off, and keeps one person's refusal apart from the rest", async () => {
    const person = {
      id: "v1.a",
      firstName: "Naledi",
      lastName: "Okafor",
      jobTitle: { title: "CFO" },
      company: { name: "Fernhill Pumps", domain: "www.fernhill.example" },
      emails: [{ email: "naledi@fernhill.example", type: "work", confidence: "A+" }],
      phones: [{ number: "+27830000002", type: "mobile", doNotCall: false }],
    };
    answers(200, {
      requestId: "r2",
      results: [person, { id: "v1.b", error: { code: "COMPLIANCE_RESTRICTED", message: "restricted" } }],
      billing: { creditsCharged: 6, resultsReturned: 1 },
    });
    expect(await revealProspects(["v1.a", "v1.b"])).toEqual({
      ok: true,
      creditsCharged: 6,
      revealed: [
        { contactId: "v1.a", contact: person },
        { contactId: "v1.b", contact: null, error: "COMPLIANCE_RESTRICTED" },
      ],
    });
    expect(sent()).toEqual({
      url: "https://api.lusha.com/v3/contacts/enrich",
      body: { ids: ["v1.a", "v1.b"], reveal: ["emails", "phones"], waterfallEnabled: false },
    });
  });

  it("never repeats a paid call whose connection dropped, and asks for no more than Lusha takes", async () => {
    fetchMock.mockRejectedValue(new Error("socket hang up"));
    expect(await revealProspects(["v1.a"])).toEqual({ ok: false, reason: "error", detail: "socket hang up" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await revealProspects(Array.from({ length: 101 }, (_, i) => `v1.${i}`))).toMatchObject({ ok: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("repeats a paid call once on a 5xx", async () => {
    answers(503, {});
    expect(await revealProspects(["v1.a"])).toEqual({ ok: false, reason: "error", detail: "http 503" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("getAccountUsage", () => {
  it("reads v3's credits", async () => {
    answers(200, { credits: { total: 1434, used: 849, remaining: 585 }, plan: { category: "professional" } });
    expect(await getAccountUsage()).toEqual({ ok: true, usage: { total: 1434, used: 849, remaining: 585 } });
    expect(sent().url).toBe("https://api.lusha.com/v3/account/usage");
  });

  it("says why there is no balance", async () => {
    answers(410, { statusCode: 410, message: "V2 API access is not available for this account." });
    expect(await getAccountUsage()).toEqual({
      ok: false,
      reason: "error",
      detail: "http 410: V2 API access is not available for this account.",
    });
    answers(403, { message: "V3 API access is not enabled for your account" });
    expect(await getAccountUsage()).toMatchObject({ reason: "auth", detail: "http 403: V3 API access is not enabled for your account" });
    answers(429, {});
    expect(await getAccountUsage()).toMatchObject({ reason: "rate_limited" });
    key.value = undefined;
    expect(await getAccountUsage()).toEqual({ ok: false, reason: "not_configured" });
  });
});

it("does not take v3's private address for the work email an import waits for", () => {
  const contact = { emails: [{ email: "naledi@home.example", type: "private" }] };
  expect(readinessOf(contact, "email")).toEqual({ ready: false, reason: "no_email" });
});

it("leaves out a direct or office number Lusha marks do-not-call, and keeps the mobile callable", () => {
  const blank = {
    email: null, phone: null, hqPhone: null, directPhone: null, jobTitle: null, linkedinUrl: null, location: null,
    lastName: "", hasCompany: false, doNotCall: false,
  };
  const { patch, doNotCall } = mapLushaToContactPatch(
    {
      phones: [
        { number: "+27830000002", type: "mobile", doNotCall: false },
        { number: "+27110000003", type: "direct", doNotCall: true },
        { number: "+27110000004", type: "work", doNotCall: true },
        { number: "+27110000005", type: "work", doNotCall: false },
      ],
    },
    blank,
  );
  expect(patch).toEqual({ phone: "+27830000002", hqPhone: "+27110000005" });
  expect(doNotCall).toBe(false);
});

it("imports without a requestId, and still takes one from an agent that has it", async () => {
  const importProspects = vi.fn(async () => ({ ok: true as const, created: [], skipped: 0, errors: 0, creditsCharged: 0 }));
  const registry = new ToolRegistry();
  registerContactReads(registry, {} as CrmReadLayer);
  registerContactWrites(registry, { importProspects } as unknown as CrmWriteLayer);
  const tool = (name: string) => registry.tools.find((t) => t.def.name === name)!;
  for (const args of [{ contactIds: ["v1.a"] }, { contactIds: ["v1.a"], requestId: "r1" }])
    expect((await tool("prospect_import").handler({} as never, args)).isError).toBeUndefined();
  expect(importProspects).toHaveBeenCalledTimes(2);
  for (const name of ["prospect_import", "prospect_search", "lusha_credit_usage"] as const) {
    const schema = tool(name).def.inputSchema as { properties?: object; required?: string[] };
    expect({ params: Object.keys(schema.properties ?? {}).sort(), required: [...(schema.required ?? [])].sort() }).toEqual(contract[name]);
  }
});
