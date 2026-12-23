import { beforeAll, expect, it, vi } from "vitest";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";

/** What the other apps ask Swift, through its one door and a real database. */
vi.hoisted(() => {
  process.env.GROWTH_CAPE_SECRET = "growth-cape-pair-secret-0123456789abcdef";
  process.env.CAPE_ORIGIN = "https://calls.test.invalid";
  process.env.GROWTH_CULPEO_SECRET = "growth-culpeo-pair-secret-0123456789abcdef";
  process.env.COMMUNICATIONS_ORIGIN = "https://help.test.invalid";
  process.env.GROWTH_FENNEC_SECRET = "growth-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
  process.env.GROWTH_PAMPAS_SECRET = "growth-pampas-pair-secret-0123456789abcdef";
  process.env.PAMPAS_ORIGIN = "https://forms.test.invalid";
});
const m = await import("@codefox/shared/suite/growth-messages.ts");
const { resetDb } = await import("@/lib/test/db");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "growth", { cape: "growth-cape-pair-secret-0123456789abcdef", communications: "growth-culpeo-pair-secret-0123456789abcdef", fennec: "growth-fennec-pair-secret-0123456789abcdef", pampas: "growth-pampas-pair-secret-0123456789abcdef" });
const at = new Date().toISOString();
beforeAll(resetDb);

it("answers Cape and Culpeo", async () => {
  expect(await ask("cape", m.enrolmentActive, { ref: "enr_none" })).toMatchObject({ ok: true, data: { active: false } });
  expect(await ask("communications", m.stepActive, { ref: "stp_none" })).toMatchObject({ ok: true, data: { active: false } });
  expect(await ask("communications", m.whatsAppHeard, {})).toMatchObject({ ok: false, status: 400 });
});

it("answers Fennec", async () => {
  expect(await ask("fennec", m.sequenceEnrol, { key: "job_1", sequenceId: "seq_none", contactId: "con_none", dealId: null, at })).toMatchObject({ ok: false, status: 409, error: "not_yet" });
  expect(await ask("fennec", m.sequenceStop, { key: "job_2", contactId: "con_none", dealId: null, reason: "deal_won", at } as never)).toMatchObject({ ok: true, data: { accepted: true } });
  expect(await ask("fennec", m.sequenceAdd, { key: "job_3", actorEmail: "nobody@example.test", contactId: "con_none", sequenceId: "sqn_none", reason: "Met" } as never)).toMatchObject({ ok: true, data: { ok: false, reason: "not_a_user" } });
  expect(await ask("fennec", m.marketingOfPerson, { contactId: "con_none", actorEmail: "nobody@example.test" })).toEqual({ ok: true, data: { known: false } });
  expect(await ask("fennec", m.marketingOfRecord, { kind: "deal", id: "del_none", actorEmail: "nobody@example.test" })).toEqual({ ok: true, data: { known: false } });
});

it("answers Pampas, a refusal in its own words", async () => {
  expect(await ask("pampas", m.signUpForms, {})).toEqual({ ok: true, data: { forms: [] } });
  expect(await ask("pampas", m.surveysRead, {})).toEqual({ ok: true, data: { surveys: [] } });
  for (const message of [m.signUpTake, m.surveyPair, m.surveyAnswer] as SuiteMessage<unknown, unknown>[]) expect(await ask("pampas", message, {})).toMatchObject({ ok: false, status: 400, error: "bad_request", body: { message: expect.any(String) } });
});

it("opens nobody's messages to another app", async () => {
  expect(await ask("cape", m.stepActive, { ref: "x" })).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("pampas", m.sequenceStop, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", m.signUpTake, {})).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
});

it("asks Cape, Culpeo and Pampas, and tells Fennec", async () => {
  const { askCapeCalls, setCapeFetchForTests } = await import("@/lib/outbound/engine/cape");
  const { askCulpeoDoor } = await import("@/lib/outbound/culpeo-ask");
  const { setPampasFetchForTests, setPampasOrigins } = await import("@/lib/forms/pampas-client");
  const calls = { viewerEmail: null, calls: [{ callId: "int_1", ref: "enr_1" }] };
  setCapeFetchForTests(standInDoor("cape", process.env.GROWTH_CAPE_SECRET!, [answers(m.callFacts, () => ({ calls: [] }))]));
  expect(await askCapeCalls(calls, new Date())).toEqual({ calls: [] });
  setCapeFetchForTests((async () => new Response(null, { status: 404 })) as typeof fetch);
  expect(await askCapeCalls(calls, new Date())).toBe("not_offered");
  setCapeFetchForTests(null);
  const { setFennecFetchForTests, tellFennec } = await import("@/lib/fennec/client");
  const { timelineTell } = await import("@codefox/shared/suite/fennec-growth-messages.ts");
  const batch = { batchId: "bat_1", events: [{ kind: "score" as const, contactId: "con_1", at, score: 64, band: null, url: null }] };
  setFennecFetchForTests(standInDoor("fennec", process.env.GROWTH_FENNEC_SECRET!, [answers(timelineTell, (said) => ({ accepted: true as const, replay: said.batchId !== "bat_1" }))]));
  expect(await tellFennec(batch)).toEqual({ ok: true, data: { accepted: true, replay: false } });
  setFennecFetchForTests(null);
  vi.stubGlobal("fetch", standInDoor("communications", process.env.GROWTH_CULPEO_SECRET!, [answers(m.conversationOpenWith, () => ({ open: false, since: null }))]));
  expect(await askCulpeoDoor(m.conversationOpenWith, { email: "ana@example.test" })).toMatchObject({ ok: true, data: { open: false } });
  vi.stubGlobal("fetch", (async () => new Response(null, { status: 404 })) as typeof fetch);
  expect(await askCulpeoDoor(m.conversationOpenWith, { email: "ana@example.test" })).toEqual({ ok: false, why: "absent" });
  vi.unstubAllGlobals();
  setPampasFetchForTests(standInDoor("pampas", process.env.GROWTH_PAMPAS_SECRET!, [answers(m.formOrigins, () => Response.json({ error: "unknown_form", message: "Pampas has no such form." }, { status: 404 }))]));
  expect(await setPampasOrigins("0123456789abcdef", [])).toMatchObject({ ok: false, why: "refused", status: 404, error: "unknown_form" });
  setPampasFetchForTests(null);
});
