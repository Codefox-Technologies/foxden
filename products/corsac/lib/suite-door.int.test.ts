import { expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

vi.hoisted(() => {
  process.env.LIBRARY_CORSAC_SECRET = "corsac-library-pair-secret-0123456789abcdef";
});
const { deliveryDecide } = await import("@codefox/shared/suite/app-messages.ts");
const { instanceOrgId } = await import("@/lib/suite/notify");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "corsac", { library: "corsac-library-pair-secret-0123456789abcdef" });
const decide = (orgId: string, id: string) => ({ v: 1, source: "library", type: "library.outsider.delivery", orgId, id, emittedAt: new Date().toISOString(), delivery: {} }) as never;

it("decides once for each of Library's own ids, and for its own organisation", async () => {
  const id = `msg_${Date.now().toString(36)}`;
  expect(await ask("library", deliveryDecide, decide(instanceOrgId()!, id))).toMatchObject({ ok: true });
  expect(await ask("library", deliveryDecide, decide(instanceOrgId()!, id))).toMatchObject({ ok: false, status: 401, error: "stale_request" });
  expect(await ask("library", deliveryDecide, decide("org_other_test", `${id}b`))).toMatchObject({ ok: false, status: 403, error: "unknown_org" });
  expect(await ask("fennec", deliveryDecide, decide(instanceOrgId()!, `${id}c`), "corsac-library-pair-secret-0123456789abcdef")).toMatchObject({ status: 404, error: "not_configured" });
});
