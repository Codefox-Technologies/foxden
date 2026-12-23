import { expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

/** What the other apps ask Cape, through its one door and a real database. */
vi.hoisted(() => {
  process.env.CAPE_FENNEC_SECRET = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.LIBRARY_CAPE_SECRET = "cape-library-pair-secret-0123456789abcdef";
  process.env.GROWTH_CAPE_SECRET = "cape-growth-pair-secret-0123456789abcdef";
});
const { callFollowUps, callRead } = await import("@codefox/shared/suite/app-messages.ts");
const { callFacts, callListPut } = await import("@codefox/shared/suite/growth-messages.ts");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "cape", { fennec: "cape-fennec-pair-secret-0123456789abcdef", library: "cape-library-pair-secret-0123456789abcdef", growth: "cape-growth-pair-secret-0123456789abcdef" });
const read = { type: "library.call.read" as const, orgId: "org_codefox_ai", callId: "int_none" };

it("answers Fennec, Library and Swift", async () => {
  expect(await ask("fennec", callFollowUps, { callIds: ["int_none"] })).toEqual({ ok: true, data: { items: [] } });
  expect(await ask("library", callRead, read)).toEqual({ ok: true, data: { found: false } });
  expect(await ask("growth", callFacts, { calls: [{ callId: "int_none", ref: "enr_1" }], viewerEmail: null })).toMatchObject({ ok: true, data: { calls: [] } });
  expect(await ask("growth", callListPut, { op: "remove", ref: "enr_none", why: "replied" })).toMatchObject({ ok: true });
});

it("opens nobody's messages to another app", async () => {
  expect(await ask("fennec", callRead, read)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("library", callListPut, {} as never)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", callFollowUps, { callIds: ["int_none"] }, "cape-library-pair-secret-0123456789abcdef")).toMatchObject({ status: 401 });
});
