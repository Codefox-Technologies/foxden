import { expect, it, vi } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";

/** What the other apps ask Culpeo, through its one door and a real database. */
vi.hoisted(() => {
  Object.assign(process.env, { APP_SECRET: "a-communications-test-secret-long-enough", BASE_URL: "https://chat.example.test", ORG_NAME: "Example team", DATABASE_URL: process.env.COMMUNICATIONS_TEST_DATABASE_URL });
  process.env.CULPEO_FENNEC_SECRET = "culpeo-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
  process.env.GROWTH_CULPEO_SECRET = "culpeo-growth-pair-secret-0123456789abcdef";
  process.env.GROWTH_ORIGIN = "https://growth.test.invalid";
  process.env.CULPEO_SECHURA_SECRET = "culpeo-sechura-pair-secret-0123456789abcdef";
  process.env.SECHURA_ORIGIN = "https://work.test.invalid";
});
const { conversationsOfPeople } = await import("@codefox/shared/suite/app-messages.ts");
const m = await import("@codefox/shared/suite/growth-messages.ts");
const { workFinished } = await import("@codefox/shared/suite/work-messages.ts");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "communications", { fennec: "culpeo-fennec-pair-secret-0123456789abcdef", growth: "culpeo-growth-pair-secret-0123456789abcdef", sechura: "culpeo-sechura-pair-secret-0123456789abcdef" });
const support = { reader: "nobody@example.test", emails: ["ana@example.test"] };

it("answers Fennec and Swift", async () => {
  expect(await ask("fennec", conversationsOfPeople, support)).toEqual({ ok: true, data: { conversations: [], open: 0, more: 0 } });
  expect(await ask("growth", m.conversationOpenWith, { email: "ana@example.test" })).toMatchObject({ ok: true, data: { open: false } });
  expect(await ask("growth", m.whatsAppTemplates, {})).toMatchObject({ ok: true, data: { ok: false } });
});

it("hears from Sechura that work is finished", async () => {
  const said = { sourceId: "8b7c1d0e-1111-4222-8333-444455556666", itemId: "0190a0a0-0000-7000-8000-000000000001", done: true };
  expect(await ask("sechura", workFinished, said)).toEqual({ ok: true, data: { state: "unknown" } });
  expect(await ask("fennec", workFinished, said)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
});

it("opens nobody's messages to another app", async () => {
  expect(await ask("growth", conversationsOfPeople, support)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", m.whatsAppSend, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", m.conversationHandOver, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
});

it("asks Swift whether a step is still on, and tells it what came back on WhatsApp", async () => {
  const { deliverGrowthReports, growthStepStillOn, reportToGrowth } = await import("@/lib/growth/whatsapp");
  const { getDatabase } = await import("@/lib/db/client");
  const told: unknown[] = [];
  const swift = standInDoor("growth", process.env.GROWTH_CULPEO_SECRET!, [
    answers(m.stepActive, ({ ref }) => ({ active: ref === "stp_on:1", at: new Date().toISOString() })),
    answers(m.whatsAppHeard, (report) => (told.push(report), { accepted: true as const, replay: false })),
  ]);
  expect(await growthStepStillOn("stp_on:1", { fetchImpl: swift })).toBe(true);
  expect(await growthStepStillOn("stp_off:1", { fetchImpl: swift })).toBe(false);
  const key = `suite-door:${crypto.randomUUID()}`;
  await reportToGrowth(getDatabase(), { key, kind: "delivered", ref: "stp_on:1" });
  await deliverGrowthReports(getDatabase(), { fetchImpl: swift });
  expect(told).toContainEqual(expect.objectContaining({ key, kind: "delivered", ref: "stp_on:1" }));
});
