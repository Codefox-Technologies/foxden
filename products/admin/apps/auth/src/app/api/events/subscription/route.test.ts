import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNATURE_HEADER, signBody, signedBodyPayload } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { signSuiteSubscription, subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";

/** A suite product's ask for its own subscription (H11), with the database mocked: who may ask, and where it goes. */

vi.mock("@/db/client", () => ({ db: {} }));
// Library holds the derived secret on its box while this console still holds the hand-set one: both verify.
const SECRETS: Record<string, string[]> = {
  library: ["library-explicit-secret-0123456789abcdef", "library-derived-secret-0123456789abcdef"],
  fennec: ["fennec-feed-secret-0123456789abcdef"],
};
let origins: Record<string, string | undefined> = { LIBRARY_ORIGIN: "https://library.example.com" };
vi.mock("@/config/env", async () => {
  const { verifySignature } = await import("@codefox/shared/contracts/hmac.ts");
  return {
    env: () => origins,
    feedSecretSigning: (app: string, payload: string, header: string | null) => (SECRETS[app] ?? []).find((s) => verifySignature(payload, s, header)) ?? null,
  };
});
const set = vi.fn();
vi.mock("@/modules/suite-events/service", () => ({ setAppSubscription: (...a: unknown[]) => set(...a) }));

const { POST } = await import("./route");

function ask(body: unknown, secret: string, opts: { at?: Date; bare?: boolean } = {}) {
  const raw = JSON.stringify(body);
  // Always signed as Library: a body naming another product is refused by the contract before any secret is tried.
  const headers = signSuiteSubscription(raw, "library", secret, opts.at);
  // The signature over the bare body, as `/api/events` takes it: not this route's.
  if (opts.bare) headers[SIGNATURE_HEADER] = signBody(signedBodyPayload(headers[TIMESTAMP_HEADER]!, raw), secret);
  return POST(new Request("https://admin.test/api/events/subscription", { method: "POST", headers, body: raw }));
}

const wants = { v: 1, app: "library", types: ["corsac.document.completed"] };

describe("POST /api/events/subscription", () => {
  beforeEach(() => {
    set.mockReset();
    set.mockImplementation(async (_db, input: { types: string[] }) => ({ types: input.types, enabled: true }));
    origins = { LIBRARY_ORIGIN: "https://library.example.com" };
  });

  it("sets the product's own row at its own origin, signed with a key derived from the secret it holds", async () => {
    const res = await ask(wants, SECRETS.library![1]!);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ types: ["corsac.document.completed"], enabled: true });
    expect(set).toHaveBeenCalledWith({}, {
      app: "library",
      types: ["corsac.document.completed"],
      url: "https://library.example.com/api/suite/events",
      // The secret that verified this ask (the derived one Library holds), not the one this console signs with.
      deliverySecret: subscriberDeliverySecret(SECRETS.library![1]!),
    });
  });

  it("refuses another product's credential asking as Library, and a product that may not subscribe", async () => {
    expect((await ask(wants, SECRETS.fennec![0]!)).status).toBe(401);
    expect((await ask({ ...wants, app: "fennec" }, SECRETS.fennec![0]!)).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });

  it("refuses an address in the ask: where it goes is this console's to know", async () => {
    expect((await ask({ ...wants, url: "https://evil.example/hook" }, SECRETS.library![0]!)).status).toBe(400);
    expect(set).not.toHaveBeenCalled();
  });

  it("refuses a stale timestamp, an unknown type, a type the product may not ask for, and a signature not bound to this route", async () => {
    expect((await ask(wants, SECRETS.library![0]!, { at: new Date(Date.now() - 3_600_000) })).status).toBe(401);
    expect((await ask({ ...wants, types: ["corsac.document.voided"] }, SECRETS.library![0]!)).status).toBe(400);
    expect((await ask({ ...wants, types: ["fennec.lead.created"] }, SECRETS.library![0]!)).status).toBe(400);
    expect((await ask(wants, SECRETS.library![0]!, { bare: true })).status).toBe(401);
    expect(set).not.toHaveBeenCalled();
  });

  it("answers a product this console holds no secret for exactly as a forged signature: nothing says which are linked", async () => {
    const held = SECRETS.library!;
    SECRETS.library = [];
    try {
      const unlinked = await ask(wants, held[0]!);
      const forged = await ask(wants, "a-forged-secret-of-sufficient-length-0123");
      expect([unlinked.status, await unlinked.json()]).toEqual([forged.status, await forged.json()]);
      expect(unlinked.status).toBe(401);
    } finally {
      SECRETS.library = held;
    }
    expect(set).not.toHaveBeenCalled();
  });

  it("answers no_origin when it cannot name the product's origin, and writes nothing", async () => {
    origins = {};
    const res = await ask(wants, SECRETS.library![0]!);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "no_origin" });
    expect(set).not.toHaveBeenCalled();
  });
});
