import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { buildSuiteEvent, signEventDelivery, type SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The door's refusals, with the database and the inbox mocked (H11): what is read before anything is kept. */

const FEED = "library-feed-secret-for-the-door-0123456789";
let peer: { origin: string; secret: string } | null = { origin: "https://admin.example.test", secret: FEED };
vi.mock("@/lib/config/env", () => ({ adminPeer: () => peer }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
const receive = vi.fn();
vi.mock("@/lib/brain/moments/receive", () => ({ receiveSuiteEvent: (...a: unknown[]) => receive(...a) }));
const reask = vi.fn();
vi.mock("@/lib/brain/moments/subscribe", () => ({ reaskAfterRefusal: (...a: unknown[]) => reask(...a) }));

const { POST } = await import("./route");

const event = (): SuiteEvent => buildSuiteEvent({ id: "soe_door_000001", type: "corsac.document.completed", orgId: "org_example.test", subject: { documentId: "doc_1" }, data: { recipientCount: 1 } });
const post = (raw: string, headers: Record<string, string>) => POST(new Request("http://127.0.0.1/api/suite/events", { method: "POST", body: raw, headers }));
const signed = (e: SuiteEvent, secret = subscriberDeliverySecret(FEED), now?: Date) => {
  const raw = JSON.stringify(e);
  return { raw, headers: signEventDelivery({ rawBody: raw, secret, event: e, now }) };
};

describe("POST /api/suite/events", () => {
  beforeEach(() => {
    peer = { origin: "https://admin.example.test", secret: FEED };
    receive.mockReset();
    receive.mockResolvedValue({ outcome: "taken" });
    reask.mockReset();
    reask.mockResolvedValue(true);
  });

  it("answers 503 and reads nothing while Library is not connected to Admin", async () => {
    peer = null;
    const { raw, headers } = signed(event());
    const res = await post(raw, headers);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
    expect(receive).not.toHaveBeenCalled();
  });

  it("takes a delivery signed with the key derived from the feed secret", async () => {
    const { raw, headers } = signed(event());
    expect((await post(raw, headers)).status).toBe(200);
    expect(receive).toHaveBeenCalledTimes(1);
  });

  it("refuses an unsigned delivery, one signed with the feed secret itself, and a stale one", async () => {
    const e = event();
    expect((await post(JSON.stringify(e), { "content-type": "application/json" })).status).toBe(401);
    const feed = signed(e, FEED);
    expect((await post(feed.raw, feed.headers)).status).toBe(401);
    const old = signed(e, subscriberDeliverySecret(FEED), new Date(Date.now() - 3_600_000));
    const res = await post(old.raw, old.headers);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "stale" });
    expect(receive).not.toHaveBeenCalled();
    // A signature that does not hold (a rotated secret looks like this) asks Admin again; a stale or missing one does not.
    expect(reask).toHaveBeenCalledTimes(1);
  });

  it("still answers 401 when asking Admin again fails", async () => {
    reask.mockRejectedValue(new Error("database down"));
    const feed = signed(event(), FEED);
    expect((await post(feed.raw, feed.headers)).status).toBe(401);
  });

  it("refuses a body changed after signing, a field the contract does not name, and an id header that is not the body's", async () => {
    const { raw, headers } = signed(event());
    expect((await post(raw.replace("doc_1", "doc_2"), headers)).status).toBe(401);
    const bad = signed({ ...event(), data: { recipientCount: 1, title: "Master services agreement" } } as SuiteEvent);
    expect((await post(bad.raw, bad.headers)).status).toBe(400);
    const swapped = signed(event());
    expect((await post(swapped.raw, { ...swapped.headers, "x-codefox-event-id": "soe_someone_else" })).status).toBe(400);
    expect(receive).not.toHaveBeenCalled();
  });
});
