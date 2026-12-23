import { expect, it, vi } from "vitest";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";

/** What Swift and Sechura ask Pampas, through its one door and a real database. */
vi.hoisted(() => {
  process.env.GROWTH_PAMPAS_SECRET = "pampas-growth-pair-secret-0123456789abcdef";
  process.env.GROWTH_ORIGIN = "https://growth.test.invalid";
  process.env.PAMPAS_SECHURA_SECRET = "pampas-sechura-pair-secret-0123456789abcdef";
  process.env.SECHURA_ORIGIN = "https://work.test.invalid";
});
const g = await import("@codefox/shared/suite/growth-messages.ts");
const s = await import("@codefox/shared/suite/sechura-messages.ts");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "pampas", { growth: "pampas-growth-pair-secret-0123456789abcdef", sechura: "pampas-sechura-pair-secret-0123456789abcdef" });
const key = "0123456789abcdef";
const board = { viewerEmail: "nobody@example.test", boardId: "0190a0a0-0000-7000-8000-000000000001" };

it("answers Swift, a refusal in its own words", async () => {
  expect(await ask("growth", g.formOrigins, { v: 1, growth_form_key: key, origins: [] })).toMatchObject({ ok: false, error: "unknown_form", body: { message: expect.any(String) } });
});

it("answers Sechura for the person looking", async () => {
  expect(await ask("sechura", s.boardForms, board)).toEqual({ ok: true, data: { state: "no_access" } });
});

it("opens nobody's messages to another app", async () => {
  expect(await ask("sechura", g.formMake, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("growth", s.boardForms, board)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("growth", s.boardFormMake, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
});

it("sends Swift a sign-up: taken, refused for good in Swift's words, or tried again", async () => {
  const { deliverGrowth, listGrowthForms } = await import("@/lib/destinations/growth");
  const field = (id: string, type: string, label: string) => ({ id, key: id, type, label });
  const config = { type: "growth", growthFormKey: key, emailFieldId: "email", consentFieldId: "agree" } as never;
  const ctx = {
    form: { key: "0123456789abcdef", name: "Newsletter" }, version: { number: 1 },
    definition: { fields: [field("email", "email", "Email"), field("agree", "yes_no", "Write to me")] },
    response: { id: "0190a0a0-0000-7000-8000-000000000002", verifiedEmail: null, submittedAt: new Date(), startedAt: new Date(), meta: null, utm: null },
    answers: [{ fieldId: "email", text: "Ana@example.test", value: "Ana@example.test" }, { fieldId: "agree", text: "Yes", value: true }],
  } as never;
  const taken: unknown[] = [];
  let reply: () => unknown = () => ({ state: "done", confirm: true, repeat: false });
  vi.stubGlobal("fetch", standInDoor("growth", process.env.GROWTH_PAMPAS_SECRET!, [
    answers(g.signUpTake, (signUp) => (taken.push(signUp), reply() as never)),
    answers(g.signUpForms, () => ({ forms: [] })),
  ]));
  expect(await deliverGrowth(ctx, config)).toMatchObject({ outcome: "delivered" });
  expect(taken).toEqual([expect.objectContaining({ growth_form_key: key, email: "ana@example.test", agreed: true, wording: "Write to me" })]);
  reply = () => Response.json({ error: "not_agreed", message: "Ana@example.test did not agree" }, { status: 422 });
  await expect(deliverGrowth(ctx, config)).rejects.toMatchObject({ reason: "growth_not_agreed", detail: { statusCode: 422, responseBody: expect.stringContaining("[scrubbed] did not agree") } });
  reply = () => refuse("busy", 503);
  await expect(deliverGrowth(ctx, config)).rejects.toThrow("growth returned 503");
  expect(await listGrowthForms()).toEqual([]);
  vi.unstubAllGlobals();
});
