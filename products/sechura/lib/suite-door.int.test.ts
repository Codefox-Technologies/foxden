import { beforeAll, expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

vi.hoisted(() => {
  process.env.SECHURA_FENNEC_SECRET = "sechura-fennec-pair-secret-0123456789abcdef";
  process.env.PAMPAS_SECHURA_SECRET = "sechura-pampas-pair-secret-0123456789abcdef";
  process.env.PAMPAS_ORIGIN = "https://forms.test.invalid";
});
const m = await import("@codefox/shared/suite/sechura-messages.ts");
const { resetDb } = await import("@/lib/test/db");
const { seedWorkspace } = await import("@/lib/test/factories");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "sechura", { fennec: "sechura-fennec-pair-secret-0123456789abcdef", pampas: "sechura-pampas-pair-secret-0123456789abcdef" });
const viewerEmail = "nobody@example.test";
beforeAll(async () => { await resetDb(); await seedWorkspace(); });

it("answers Fennec and Pampas for the person looking", async () => {
  expect(await ask("fennec", m.workOfCompany, { companyId: "cmp_none", viewerEmail })).toMatchObject({ ok: true, data: { state: "no_access" } });
  expect(await ask("fennec", m.workOfDeal, { dealId: "dl_none", viewerEmail })).toMatchObject({ ok: true, data: { state: "no_access" } });
  expect(await ask("pampas", m.boardsRead, { viewerEmail })).toMatchObject({ ok: true, data: { state: "no_access" } });
  expect(await ask("pampas", m.boardRead, { viewerEmail, boardId: "0190a0a0-0000-7000-8000-000000000001" })).toMatchObject({ ok: true, data: { state: "no_access" } });
});

it("opens nobody's messages to another app", async () => {
  expect(await ask("pampas", m.workOfCompany, { companyId: "cmp_none", viewerEmail })).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", m.recordMake, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", m.recordNote, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
});
