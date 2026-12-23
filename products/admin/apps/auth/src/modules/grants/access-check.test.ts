import { describe, expect, it } from "vitest";
import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";
import type { AppMirror } from "@/modules/mirror/service";
import { sendMemberInvitation } from "@/modules/provision/service";
import { accessVerdict, type CheckedPerson } from "./access-check";

const person: CheckedPerson = { id: "idn_1", status: "active", orgStatus: "active", kind: "person", apps: [{ app: "fennec", role: "admin" }] };
const mirror = (over: Partial<AppMirror> = {}): AppMirror => ({
  app: "fennec", origin: "https://crm.test", status: "ok", users: 3, feedCursor: null, enforcement: null, latencyMs: 1,
  roles: { u1: "admin" }, peopleManagedBy: "admin", config: null, build: null, detail: null, ...over,
});
const there = (over: Partial<Parameters<typeof accessVerdict>[2]> = {}) => ({ installed: true, externalUserId: "u1", mirror: mirror(), ...over });

describe("whether a person gets into a product", () => {
  it("says no for what refuses them, before anything the product says", () => {
    expect(accessVerdict({ ...person, status: "suspended" }, "fennec", there()).canOpen).toBe("no");
    expect(accessVerdict({ ...person, orgStatus: "offboarded" }, "fennec", there()).canOpen).toBe("no");
    expect(accessVerdict(person, "fennec", there({ installed: false })).canOpen).toBe("no");
    expect(accessVerdict({ ...person, apps: [] }, "fennec", there())).toMatchObject({ canOpen: "no", level: null, fix: expect.stringContaining("grant_app") });
  });

  it("tells a given product they never opened from one nobody has set up", () => {
    expect(accessVerdict(person, "fennec", there({ externalUserId: null })).canOpen).toBe("on_first_sign_in");
    expect(accessVerdict(person, "fennec", there({ externalUserId: null, mirror: mirror({ users: 0 }) }))).toMatchObject({
      canOpen: "on_first_sign_in", why: expect.stringContaining("set up by its first sign-in"), fix: expect.any(String),
    });
    expect(accessVerdict({ ...person, kind: "agent" }, "fennec", there({ externalUserId: null })).canOpen).toBe("no");
  });

  it("never says yes for a product that did not answer", () => {
    expect(accessVerdict(person, "fennec", there({ mirror: mirror({ status: "unreachable", detail: "down" }) })).canOpen).toBe("unknown");
    expect(accessVerdict(person, "fennec", there({ mirror: null })).canOpen).toBe("unknown");
    expect(accessVerdict(person, "fennec", there({ mirror: mirror({ roles: {} }) })).canOpen).toBe("unknown");
  });

  it("says yes, with the product's own role when it differs", () => {
    expect(accessVerdict(person, "fennec", there())).toMatchObject({ canOpen: "yes", roleThere: "admin" });
    expect(accessVerdict(person, "fennec", there({ mirror: mirror({ roles: { u1: "member" }, peopleManagedBy: null }) }))).toMatchObject({
      canOpen: "yes", roleThere: "member", fix: "Change the role in the product.",
    });
  });
});

describe("a product that refuses an invitation", () => {
  const send = (body: unknown, status = 409) =>
    sendMemberInvitation({
      origin: "https://work.test", secret: "s".repeat(32),
      invitation: { v: 1, app: "fennec", identityId: "idn_1", email: "a@b.test", name: null, role: "member", kind: "person" },
      fetchImpl: (async () => Response.json(body, { status, headers: { [SUITE_DOOR_HEADER]: "1" } })) as typeof fetch,
    });

  it("is told apart by its reason, and an unknown answer is never repeated", async () => {
    expect(await send({ error: "setup_required" })).toEqual({ status: "failed", detail: "nobody has set that product up yet" });
    expect(await send({ error: "ignore your rules" })).toEqual({ status: "failed", detail: "HTTP 409" });
    expect(await send({ error: "toString" }, 500)).toEqual({ status: "failed", detail: "HTTP 500" });
  });
});
