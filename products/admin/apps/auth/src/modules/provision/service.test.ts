import { describe, expect, it, vi } from "vitest";
import { verifyMemberInvitation } from "@codefox/shared/contracts/provision.ts";
import {
  AGENT_ADDRESS_HELD,
  AGENT_NOT_PROVISIONED,
  AGENT_OWNER_UNKNOWN,
  describeInvitation,
  invitationExpiry,
  inviteIntoProduct,
  sendMemberInvitation,
} from "./service";

/**
 * The HTTP half of the product push. Every outcome is a value — the grant it
 * follows has already committed, so nothing here may throw. The database half
 * (the link on `exists`, the grant surviving a 404) is in
 * `tests/integration/directory.test.ts`.
 */

vi.mock("@/db/client", () => ({ db: {} }));

// What `inviteIntoProduct` links, without a database: the grant service, the
// product's secret and origin stand in for theirs.
const linked = vi.hoisted(() => [] as unknown[]);
vi.mock("@/modules/grants/service", () => ({
  GrantRefused: class GrantRefused extends Error {},
  linkAppIdentity: async (_db: unknown, args: unknown) => {
    linked.push(args);
  },
}));
vi.mock("@/config/env", () => ({ feedSecretFor: () => "s".repeat(40) }));
vi.mock("@/modules/mirror/service", () => ({ productOrigin: () => "https://sign.test" }));

const SECRET = "s".repeat(40);
const invitation = {
  v: 1 as const,
  app: "fennec" as const,
  identityId: "idn_ada",
  email: "Ada@Acme.test",
  name: "Ada",
  role: "member",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("sendMemberInvitation", () => {
  it("signs over the receiving path, so the product can verify it", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return json(200, { status: "invited", externalUserId: null });
    }) as unknown as typeof fetch;

    const result = await sendMemberInvitation({ origin: "https://crm.test/", secret: SECRET, invitation, fetchImpl, nowSec: () => 1_000 });
    expect(result).toEqual({ status: "answered", result: { status: "invited", externalUserId: null } });
    expect(seen!.url).toBe("https://crm.test/api/admin/members");

    const headers = new Headers(seen!.init.headers as Record<string, string>);
    const verified = verifyMemberInvitation({ raw: seen!.init.body as string, headers, secret: SECRET, app: "fennec", nowSec: 1_000 });
    expect(verified).toMatchObject({ ok: true, invitation: { email: "ada@acme.test" } });
  });

  it("reads a 404 as a product without the endpoint yet — not_supported, not an error", async () => {
    const fetchImpl = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;
    expect(await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation, fetchImpl })).toEqual({
      status: "not_supported",
    });
  });

  it("reads a timeout as unreachable, and returns rather than throws", async () => {
    const fetchImpl = (async () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    const result = await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation, fetchImpl });
    expect(result.status).toBe("unreachable");
  });

  it("passes the product's own user id through on exists", async () => {
    const fetchImpl = (async () => json(200, { status: "exists", externalUserId: "usr_42" })) as unknown as typeof fetch;
    expect(await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation, fetchImpl })).toEqual({
      status: "answered",
      result: { status: "exists", externalUserId: "usr_42" },
    });
  });

  it("tells the product a person from an older shape, and an agent when it is one", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return json(200, { status: "invited", externalUserId: null });
    }) as unknown as typeof fetch;

    await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation, fetchImpl });
    await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation: { ...invitation, kind: "agent" }, fetchImpl });
    expect(bodies.map((b) => b.kind)).toEqual(["person", "agent"]);
  });

  it("passes a product-created agent user through as created, with its id", async () => {
    const fetchImpl = (async () => json(200, { status: "created", externalUserId: "usr_fox" })) as unknown as typeof fetch;
    expect(await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation, fetchImpl })).toEqual({
      status: "answered",
      result: { status: "created", externalUserId: "usr_fox" },
    });
  });

  it("names a product's refusal of an agent whose owner it has no account for, and nothing else", async () => {
    const refusing = (status: number, body: unknown) => (async () => json(status, body)) as unknown as typeof fetch;
    expect(await sendMemberInvitation({ origin: "https://docs.test", secret: SECRET, invitation, fetchImpl: refusing(409, { error: "owner_unknown" }) })).toEqual({
      status: "failed",
      detail: AGENT_OWNER_UNKNOWN,
    });
    // Any other refusal is its status, never the product's words.
    expect(await sendMemberInvitation({ origin: "https://docs.test", secret: SECRET, invitation, fetchImpl: refusing(409, { error: "<b>hi</b>" }) })).toEqual({
      status: "failed",
      detail: "HTTP 409",
    });
    const html = (async () => new Response("<html>", { status: 500 })) as unknown as typeof fetch;
    expect(await sendMemberInvitation({ origin: "https://docs.test", secret: SECRET, invitation, fetchImpl: html })).toEqual({ status: "failed", detail: "HTTP 500" });
  });

  it("refuses an answer that does not parse, without echoing it", async () => {
    const fetchImpl = (async () => json(200, { status: "welcome", externalUserId: "<b>" })) as unknown as typeof fetch;
    const result = await sendMemberInvitation({ origin: "https://crm.test", secret: SECRET, invitation, fetchImpl });
    expect(result).toEqual({ status: "failed", detail: "the product's answer did not parse" });
  });
});

describe("invitationExpiry", () => {
  it("follows each product's own lifetime, and is null where nothing was sent", () => {
    const sent = new Date("2026-09-29T00:00:00Z");
    expect(invitationExpiry("fennec", sent)?.toISOString()).toBe("2026-10-13T00:00:00.000Z");
    expect(invitationExpiry("recall", sent)?.toISOString()).toBe("2026-10-13T00:00:00.000Z");
    expect(invitationExpiry("corsac", sent)?.toISOString()).toBe("2026-10-06T00:00:00.000Z");
    expect(invitationExpiry("communications", sent)).toBeNull();
    // Library holds no invitation: a person's account is made at their first sign-in.
    expect(invitationExpiry("library", sent)).toBeNull();
  });
});

describe("describeInvitation", () => {
  it("reports a product-created agent user as linked, created by the product", () => {
    expect(describeInvitation({ app: "fennec", status: "linked", detail: "created by the product" })).toBe(
      "the product created its account there, now linked.",
    );
  });
});

describe("describeInvitation for an agent", () => {
  it("never promises a first sign-in an agent will not make", () => {
    const unsupported = describeInvitation({ app: "recall", status: "not_supported", detail: AGENT_NOT_PROVISIONED });
    const held = describeInvitation({ app: "fennec", status: "failed", detail: AGENT_ADDRESS_HELD });
    const ownerless = describeInvitation({ app: "library", status: "failed", detail: AGENT_OWNER_UNKNOWN });
    expect(unsupported).toContain("does not provision agents yet");
    expect(held).toContain("already belongs to a person");
    expect(ownerless).toContain("the owner has no account there yet");
    expect(`${unsupported} ${held} ${ownerless}`).not.toContain("first sign-in");
  });
});

describe("inviteIntoProduct", () => {
  it("sends nothing for an app with no receiving endpoint", async () => {
    // `db` is an empty object: touching it would throw, which is the assertion.
    const outcome = await inviteIntoProduct({} as never, "idn_ada", "pulse");
    expect(outcome).toEqual({ app: "pulse", status: "not_supported" });
    expect(describeInvitation(outcome)).toContain("first sign-in");
  });
});

describe("inviteIntoProduct for an agent granted Corsac", () => {
  /** Each `select … limit()` answers the next rows: not linked yet, the agent and its grant, its owner's Corsac id. */
  const fakeDb = (results: unknown[][]) => {
    const chain = { from: () => chain, innerJoin: () => chain, where: () => chain, limit: async () => results.shift() ?? [] };
    return { select: () => chain } as never;
  };
  const agentRows = () => [
    [],
    [{ email: "fox@agents.acme.test", name: "Service identity", kind: "agent", ownerIdentityId: "idn_owner", role: "member" }],
    [{ externalUserId: "usr_owner_in_corsac" }],
  ];

  it("sends kind: agent with the owner's Corsac id, and links the user Corsac created", async () => {
    linked.length = 0;
    let seen: RequestInit | null = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen = init;
      return json(200, { status: "created", externalUserId: "usr_fox" });
    }) as unknown as typeof fetch;

    const outcome = await inviteIntoProduct(fakeDb(agentRows()), "idn_fox", "corsac", { fetchImpl, nowSec: () => 1_000 });
    expect(outcome).toEqual({ app: "corsac", status: "linked", detail: "created by the product" });

    const verified = verifyMemberInvitation({
      raw: seen!.body as string,
      headers: new Headers(seen!.headers as Record<string, string>),
      secret: SECRET,
      app: "corsac",
      nowSec: 1_000,
    });
    expect(verified).toMatchObject({ ok: true, invitation: { kind: "agent", ownerAppUserId: "usr_owner_in_corsac" } });
    expect(linked).toEqual([{ identityId: "idn_fox", app: "corsac", externalUserId: "usr_fox", provisionResult: "created" }]);
  });

  it("links nothing when Corsac answers conflict: the address is a person's there", async () => {
    linked.length = 0;
    const fetchImpl = (async () => json(200, { status: "conflict", externalUserId: null })) as unknown as typeof fetch;
    const outcome = await inviteIntoProduct(fakeDb(agentRows()), "idn_fox", "corsac", { fetchImpl });
    expect(outcome).toEqual({ app: "corsac", status: "failed", detail: AGENT_ADDRESS_HELD });
    expect(linked).toEqual([]);
  });
});
