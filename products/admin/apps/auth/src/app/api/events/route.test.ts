import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNATURE_HEADER, signBody, signedBodyPayload } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { buildSuiteEvent, SUITE_EVENT_VERSION } from "@codefox/shared/contracts/suite-events.ts";

/** The receiver's decisions with the database mocked: who may push which product's events. */

vi.mock("@/db/client", () => ({ db: {} }));
const SECRETS: Record<string, string> = {
  fennec: "fennec-feed-secret-0123456789abcdef",
  recall: "recall-feed-secret-0123456789abcdef",
};
vi.mock("@/config/env", async () => {
  const { verifySignature } = await import("@codefox/shared/contracts/hmac.ts");
  return {
    feedSecretFor: (app: string) => SECRETS[app] ?? null,
    verifyFeedSignature: (app: string, payload: string, header: string | null) =>
      !!SECRETS[app] && verifySignature(payload, SECRETS[app]!, header),
  };
});
const ingest = vi.fn();
vi.mock("@/modules/suite-events/service", () => ({ ingestSuiteEvents: (...a: unknown[]) => ingest(...a) }));

const { POST } = await import("./route");

const lead = () =>
  buildSuiteEvent({ id: "evt_route_0001", type: "fennec.lead.created", orgId: null, subject: { leadId: "led_1" }, data: { source: null } });

function push(body: unknown, secret: string, opts: { ts?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = opts.ts ?? Math.floor(Date.now() / 1000).toString();
  return POST(
    new Request("https://admin.test/api/events", {
      method: "POST",
      headers: { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: signBody(signedBodyPayload(ts, raw), secret) },
      body: raw,
    }),
  );
}

describe("POST /api/events", () => {
  beforeEach(() => {
    ingest.mockReset();
    ingest.mockResolvedValue({ inserted: 1, duplicates: 0, deliveries: 0 });
  });
  const batch = () => ({ v: SUITE_EVENT_VERSION, events: [lead()] });

  it("accepts a batch signed with the pushing product's own secret", async () => {
    expect((await push(batch(), SECRETS.fennec!)).status).toBe(200);
    expect(ingest).toHaveBeenCalledTimes(1);
  });

  it("refuses Arctic's credentials pushing a Fennec event (the product is verified, not trusted)", async () => {
    expect((await push(batch(), SECRETS.recall!)).status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("refuses a stale timestamp and a batch mixing products", async () => {
    const old = (Math.floor(Date.now() / 1000) - 3600).toString();
    expect((await push(batch(), SECRETS.fennec!, { ts: old })).status).toBe(401);
    const meeting = buildSuiteEvent({ id: "evt_route_0002", type: "arctic.meeting.ended", orgId: null, subject: { meetingId: "m1" }, data: { notesReady: true } });
    expect((await push({ v: SUITE_EVENT_VERSION, events: [lead(), meeting] }, SECRETS.fennec!)).status).toBe(400);
  });

  it("refuses an event carrying a field the catalogue does not name", async () => {
    const bad = { ...lead(), data: { source: null, notes: "secret deal terms" } };
    expect((await push({ v: SUITE_EVENT_VERSION, events: [bad] }, SECRETS.fennec!)).status).toBe(400);
    expect(ingest).not.toHaveBeenCalled();
  });
});
