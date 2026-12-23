import { expect, it, vi } from "vitest";
import { actionItemsRead, bookingLinks, meetingFile, meetingsWanted } from "@codefox/shared/suite/app-messages.ts";
import { bookingDefaultLink } from "@codefox/shared/suite/growth-messages.ts";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));
await createTestDatabase();
Object.assign(process.env, {
  AUTH_SECRET: "suite-door-test-secret-0123456789abcdef",
  APP_URL: "https://arctic.example.test",
  FENNEC_ORIGIN: "https://fennec.example.test",
  CRM_WEBHOOK_URL: "https://fennec.example.test/api/webhooks/arctic",
  CRM_WEBHOOK_SECRET: "arctic-fennec-pair-secret-0123456789abcdef",
  LIBRARY_ORIGIN: "https://docs.example.test",
  LIBRARY_ARCTIC_SECRET: "arctic-library-pair-secret-0123456789abcdef",
  GROWTH_ARCTIC_SECRET: "arctic-growth-pair-secret-0123456789abcdef",
});
await (await import("./db")).applySchema();
const { POST } = await import("../app/api/suite/call/route");
const ask = askerOf(POST, "recall", {
  fennec: "arctic-fennec-pair-secret-0123456789abcdef",
  library: "arctic-library-pair-secret-0123456789abcdef",
  growth: "arctic-growth-pair-secret-0123456789abcdef",
});
const wants = { type: "library.calls" as const, orgId: "org_example_test", calls: "shared" as const, setAt: new Date().toISOString() };

it("answers Fennec and Library", async () => {
  expect(await ask("fennec", bookingLinks, { email: "nobody@example.test" })).toMatchObject({ ok: true, data: { links: [] } });
  expect(await ask("fennec", actionItemsRead, { meetingIds: ["mtg_none"] })).toEqual({ ok: true, data: { meetings: [] } });
  expect(await ask("library", meetingsWanted, wants)).toMatchObject({ ok: true, data: { calls: "shared" } });
});

it("answers Swift", async () => {
  expect(await ask("growth", bookingDefaultLink, { v: 1, email: "nobody@example.test" })).toEqual({ ok: true, data: { url: null, title: null } });
});

it("opens nobody's messages to another app, and tells no other CRM who can be booked", async () => {
  expect(await ask("library", actionItemsRead, { meetingIds: ["mtg_none"] })).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", meetingsWanted, wants)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  process.env.CRM_WEBHOOK_URL = "https://another-crm.example.test/hook";
  expect(await ask("fennec", bookingLinks, { email: "nobody@example.test" })).toMatchObject({ ok: false, status: 404, error: "not_configured" });
});

it("tells Library of a meeting", async () => {
  const { buildCrmWithdrawn, sendLibraryEvent } = await import("./crm-notify");
  const event = buildCrmWithdrawn({ id: "mtg_1", orgId: "org_example_test" }, "2026-12-01T00:00:00.000Z");
  const told: unknown[] = [];
  let refused = false;
  const library = standInDoor("library", process.env.LIBRARY_ARCTIC_SECRET!, [answers(meetingFile, (meeting) => (told.push(meeting), refused ? refuse("unknown_org", 422) : { outcome: "withdrawn" }))]);
  vi.stubGlobal("fetch", library);
  expect(await sendLibraryEvent(event)).toEqual({ status: "delivered", answer: { outcome: "withdrawn" } });
  expect(told).toEqual([event]);
  refused = true;
  expect(await sendLibraryEvent(event)).toEqual({ status: "failed", reason: "http_422" });
  vi.unstubAllGlobals();
});
