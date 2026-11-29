import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

/**
 * What the playground mode closes in Fennec's own code (config/playground.ts):
 * the callback admits only the visitor, the password door and invitations are
 * dark, and mail leaves only for the visitor's own address. Only the
 * environment and the database are faked.
 */

const ORIGIN = "https://fennec.test";
const VISITOR = { org: "pg_usr_01HXYZ1234", email: "visitor@gmail.example" };
const box = vi.hoisted(() => ({ claims: {} as Record<string, unknown>, provisioned: 0, resend: [] as unknown[] }));

vi.mock("@/config/env", () => ({
  env: () => ({
    APP_ORIGIN: ORIGIN,
    NODE_ENV: "production",
    PLAYGROUND_MODE: "on",
    PLAYGROUND_VISITOR_ORG: VISITOR.org,
    PLAYGROUND_VISITOR_EMAIL: VISITOR.email,
    RESEND_API_KEY: "re_test",
  }),
  codefoxAuthConfig: () => null,
  centralDirectoryConfig: () => null,
  features: { peopleFromAdmin: () => false, codefoxSso: () => true, googleSso: () => false, entraSso: () => false },
}));
vi.mock("@/db/client", () => ({ db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) }, sql: {} }));
vi.mock("@/lib/session", () => ({ setSessionCookie: async () => {} }));
vi.mock("@/modules/access/feed", () => ({ refreshAccessNow: async () => {} }));
vi.mock("@/modules/access/people-from-admin", () => ({ foldSignInRole: async () => {} }));
vi.mock("@/lib/client-ip", () => ({ clientIp: () => "203.0.113.9" }));
vi.mock("@/modules/auth/codefox", () => ({
  CODEFOX_OAUTH_COOKIE: "fennec_codefox_oauth",
  clearedCodefoxCookieOptions: () => ({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 0 }),
  codefoxAuthClient: () => ({
    redeem: async () => ({ ok: true, claims: { jti: `jti_${Math.random()}`, sub: "idn_1", name: "V", ...box.claims } }),
    reportLink: async () => ({ ok: true }),
  }),
}));
vi.mock("@/modules/auth/service", () => ({
  createSession: async () => "tok",
  findOrCreateSsoUser: async () => {
    box.provisioned += 1;
    return { id: "usr_1" };
  },
}));
vi.mock("@codefox/shared/email/resend.ts", async (real) => ({
  ...(await real<typeof import("@codefox/shared/email/resend.ts")>()),
  sendResendEmail: async (email: unknown) => {
    box.resend.push(email);
    return { id: "re_1" };
  },
}));

import { GET as callback } from "@/app/api/auth/codefox/callback/route";
import { sendMail } from "@/modules/messaging/transport";

const land = async () => {
  const cookie = `fennec_codefox_oauth=${encodeURIComponent(JSON.stringify({ state: "s", verifier: "v" }))}`;
  const res = await callback(new NextRequest(`${ORIGIN}/api/auth/codefox/callback?code=c&state=s`, { headers: { cookie } }));
  return res.headers.get("location");
};

describe("the playground's Codefox callback", () => {
  it("signs the visitor in", async () => {
    box.claims = { orgId: VISITOR.org, email: VISITOR.email };
    box.provisioned = 0;
    expect(await land()).toBe(`${ORIGIN}/`);
    expect(box.provisioned).toBe(1);
  });

  it("refuses another visitor before any row is made, and says no_grant", async () => {
    box.claims = { orgId: "pg_usr_OTHER99999", email: "other@gmail.example" };
    box.provisioned = 0;
    expect(await land()).toBe(`${ORIGIN}/login?error=no_grant`);
    expect(box.provisioned).toBe(0);
  });

  it("refuses the visitor's address under another workspace, and an assertion with no workspace", async () => {
    for (const claims of [{ orgId: "pg_usr_OTHER99999", email: VISITOR.email }, { email: VISITOR.email }]) {
      box.claims = claims;
      box.provisioned = 0;
      expect(await land()).toBe(`${ORIGIN}/login?error=no_grant`);
      expect(box.provisioned).toBe(0);
    }
  });
});

describe("mail on the playground", () => {
  const mail = (to: string | string[]) => ({ from: "Fennec <noreply@cloud.example>", to, subject: "s", html: "<p>h</p>" });

  it("goes to the visitor's own address", async () => {
    box.resend = [];
    await sendMail(mail(VISITOR.email));
    expect(box.resend).toHaveLength(1);
  });

  it("is refused for anyone else, whatever asked, and nothing leaves", async () => {
    box.resend = [];
    await expect(sendMail(mail("lead@velmora-logistics.example"))).rejects.toThrow(/turned off on the playground/);
    await expect(sendMail(mail([VISITOR.email, "lead@velmora-logistics.example"]))).rejects.toThrow(/playground/);
    expect(box.resend).toEqual([]);
  });
});

describe("the doors a playground install does not have", () => {
  it("has no password door, even for an account holding a hash", async () => {
    const { loginWithPassword } = await vi.importActual<typeof import("@/modules/auth/service")>("@/modules/auth/service");
    const db = { select: () => { throw new Error("the database must not be asked"); } };
    await expect(loginWithPassword(db as never, VISITOR.email, "pw")).resolves.toEqual({ ok: false, refusal: "disabled" });
  });

  it("does not draw the password door", async () => {
    const { signInDoors } = await vi.importActual<typeof import("@/modules/auth/sign-in-doors")>("@/modules/auth/sign-in-doors");
    expect(signInDoors().password).toBe(false);
  });

  it("refuses an invitation", async () => {
    const { inviteMember } = await vi.importActual<typeof import("@/modules/auth/members")>("@/modules/auth/members");
    const db = { transaction: () => { throw new Error("the database must not be asked"); } };
    await expect(inviteMember(db as never, null, { email: "a@b.example", role: "member" })).rejects.toThrow(/Inviting people is turned off on the playground/);
  });
});
