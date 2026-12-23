import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actorFromSessionToken, createSession } from "@/lib/auth/session";
import { authenticate } from "@/lib/api/gate";
import { addClientContact, setClientContactActive } from "@/lib/clients/contacts";
import { one, rows, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { clearSentMailbox, sendMail, sentMailbox } from "@/lib/email/transport";
import { applyNow } from "@/lib/changesets/proposals";
import { resetDb } from "@/lib/test/db";
import { makeClientAccount, makePrincipal, seedWorkspace, type Seed } from "@/lib/test/factories";
import type { Id } from "@/lib/core/types";
import { POST as requestLink } from "@/app/(portal)/portal/login/request/route";
import { POST as verifyLink } from "@/app/(portal)/portal/login/verify/route";
import { POST as passwordSignIn } from "@/app/(portal)/portal/login/password/route";
import { POST as logout } from "@/app/(portal)/portal/login/logout/route";
import { POST as accountPassword } from "@/app/(portal)/portal/login/account/password/route";
import { addPortalHost, verifyPortalHost } from "./hosts";
import { peekPortalLink } from "./magic-link";
import { PORTAL_COOKIE, portalActorFromToken } from "./session";
import { setPortalEnabled, setPortalPasswordAllowed } from "./settings";
import { resolvePortalOrigin } from "./request";
import { portalOpen, setPortalBranding, setPortalLogo } from "./settings";
import { GET as logo } from "@/app/(portal)/portal/login/logo/route";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { SESSION_COOKIE } from "@/lib/auth/session";

// The request route checks a custom host's CNAME again before mailing a link built for it. In this suite
// every name still points at this instance.
vi.mock("node:dns/promises", async (orig) => ({
  ...(await orig<typeof import("node:dns/promises")>()),
  resolveCname: async () => [new URL(process.env.BASE_URL!).hostname],
}));

// The real one, unless a test makes it fail.
vi.mock("@/lib/email/transport", async (orig) => {
  const real = await orig<typeof import("@/lib/email/transport")>();
  return { ...real, sendMail: vi.fn(real.sendMail) };
});

/**
 * What must hold:
 * - a magic link is single use, confirmed by POST, and opens only a CLIENT identity; an address held in
 * two accounts gets one link that asks which;
 * - a staff cookie, an API key or a public-link token never authenticates the portal, and a portal session
 * never authenticates staff, the API or SSE;
 * - links and cookies are built from BASE_URL or a VERIFIED host, never the Host header;
 * - the portal is off until an admin turns it on, and turning it off ends every session.
 */
const BASE = process.env.BASE_URL!; // http://localhost:3000
const BASE_HOST = new URL(BASE).host;
let ipSeq = 0;
const freshIp = () => `198.51.100.${++ipSeq}`;

type Form = Record<string, string>;
interface Hit { host?: string; cookie?: string; origin?: string | null; ip?: string }
function req(path: string, form: Form, hit: Hit = {}): Request {
  const host = hit.host ?? BASE_HOST;
  const scheme = host === BASE_HOST ? new URL(BASE).protocol : "http:";
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded", host, "x-forwarded-for": hit.ip ?? freshIp() });
  if (hit.origin !== null) headers.set("origin", hit.origin ?? `${scheme}//${host}`);
  if (hit.cookie) headers.set("cookie", hit.cookie);
  return new Request(`${scheme}//${host}${path}`, { method: "POST", headers, body: new URLSearchParams(form) });
}
const location = (r: Response) => r.headers.get("location") ?? "";
const setCookie = (r: Response) => r.headers.get("set-cookie") ?? "";
const tokenFromMail = (to: string) => {
  const m = [...sentMailbox].reverse().find((x) => x.to === to);
  const url = m ? /https?:\/\/[^\s"<]+\/portal\/login\/magic\?token=([A-Za-z0-9_%-]+)/.exec(m.text) : null;
  return url ? { url: url[0], token: decodeURIComponent(url[1]!) } : null;
};
const sessionFrom = (r: Response) => new RegExp(`${PORTAL_COOKIE}=(pss_[A-Za-z0-9_-]+)`).exec(setCookie(r))?.[1] ?? null;
const canonical = () => withReadSnapshot((tx) => resolvePortalOrigin(tx, BASE_HOST)).then((o) => o!);

let seed: Seed;
beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
  seed = await seedWorkspace();
});

async function portalOn() {
  await withCommandTx((tx) => setPortalEnabled(tx, seed.admin, true));
}
async function contact(account: { key: string }, email: string, name = "Cleo Client"): Promise<Id> {
  return (await withCommandTx((tx) => addClientContact(tx, seed.admin, { account: account.key, name, email }))).id;
}
async function signInByLink(email: string, hit: Hit = {}, account?: Id): Promise<string | null> {
  const r = await requestLink(req("/portal/login/request", { email }, hit));
  expect(r.status).toBe(303);
  const t = tokenFromMail(email);
  if (!t) return null;
  const v = await verifyLink(req("/portal/login/verify", { token: t.token, ...(account ? { account } : {}) }, hit));
  return sessionFrom(v);
}

describe("the workspace switch (off until an admin turns it on)", () => {
  it("while off nobody signs in, and the sign-in routes answer 404", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const r = await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }));
    expect(r.status).toBe(404);
    expect(sentMailbox).toHaveLength(0);
  });

  it("only an admin in the app, recently signed in, switches it; off ends every portal session", async () => {
    const member = await makePrincipal(seed);
    await expect(withCommandTx((tx) => setPortalEnabled(tx, member, true))).rejects.toMatchObject({ code: "forbidden" });
    await expect(withCommandTx((tx) => setPortalEnabled(tx, { ...seed.admin, recentAuth: false }, true))).rejects.toMatchObject({ code: "reauth_required" });
    await expect(withCommandTx((tx) => setPortalEnabled(tx, { ...seed.admin, channel: "api_key" }, true))).rejects.toMatchObject({ code: "forbidden" });
    await portalOn();
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const s = await signInByLink("cleo@acme.example");
    expect(s).toBeTruthy();
    expect(await portalActorFromToken(s!, await canonical())).not.toBeNull();
    expect(await withReadSnapshot((tx) => portalOpen(tx, seed.workspaceId))).toBe(true);
    const off = await withCommandTx((tx) => setPortalEnabled(tx, seed.admin, false));
    expect(off.endedSessions).toBe(1);
    expect(await withReadSnapshot((tx) => portalOpen(tx, seed.workspaceId))).toBe(false); // Approval links read this
    expect(await portalActorFromToken(s!, await canonical())).toBeNull();
    // On again: the old session stays gone.
    await portalOn();
    expect(await portalActorFromToken(s!, await canonical())).toBeNull();
  });
});

describe("magic link (§10.5: magic link by default)", () => {
  beforeEach(portalOn);

  it("is single use, confirmed only by POST, and opens a session for the client", async () => {
    const acme = await makeClientAccount(seed, { name: "Acme Ltd" });
    const cleo = await contact(acme, "cleo@acme.example");
    await requestLink(req("/portal/login/request", { email: "Cleo@Acme.example " }));
    const t = tokenFromMail("cleo@acme.example")!;
    expect(t.url.startsWith(`${BASE}/portal/login/magic?token=`)).toBe(true);
    // Peeking (the GET page) never spends it.
    expect(await peekPortalLink(t.token, await canonical())).toMatchObject({ email: "cleo@acme.example", accounts: [{ principalId: cleo, accountName: "Acme Ltd" }] });
    expect(await peekPortalLink(t.token, await canonical())).not.toBeNull();
    const v = await verifyLink(req("/portal/login/verify", { token: t.token }));
    expect(v.status).toBe(303);
    expect(location(v)).toBe(`${BASE}/portal`);
    const token = sessionFrom(v)!;
    const actor = await portalActorFromToken(token, await canonical());
    expect(actor).toMatchObject({ kind: "portal", principalId: cleo, clientAccountId: acme.id, email: "cleo@acme.example", workspaceId: seed.workspaceId });
    // Spent: the second POST is refused and mints nothing.
    const again = await verifyLink(req("/portal/login/verify", { token: t.token }));
    expect(location(again)).toBe(`${BASE}/portal/login?error=expired`);
    expect(sessionFrom(again)).toBeNull();
    expect(await peekPortalLink(t.token, await canonical())).toBeNull();
  });

  it("answers the same for an unknown address, a staff address and a deactivated contact, and mails nothing", async () => {
    const acme = await makeClientAccount(seed);
    const gone = await contact(acme, "gone@acme.example");
    await withCommandTx((tx) => setClientContactActive(tx, seed.admin, { principalId: gone, active: false }));
    const answers = [];
    for (const email of ["nobody@acme.example", "admin@test.example", "gone@acme.example"]) {
      const r = await requestLink(req("/portal/login/request", { email }));
      answers.push([r.status, location(r)]);
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toEqual([303, `${BASE}/portal/login?sent=1`]);
    expect(sentMailbox).toHaveLength(0);
  });

  it("logs a failed send without the address or the link, and answers the same", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // What an SMTP server's refusal looks like: its message quotes the address.
      vi.mocked(sendMail).mockImplementationOnce(async (m) => {
        throw Object.assign(new Error(`550 <${m.to}> rejected: ${m.text}`), { code: "EENVELOPE" });
      });
      const r = await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }));
      expect([r.status, location(r)]).toEqual([303, `${BASE}/portal/login?sent=1`]);
      await vi.waitFor(() => expect(logged).toHaveBeenCalledOnce());
      const line = logged.mock.calls[0]!.join(" ");
      expect(line).toContain("EENVELOPE");
      expect(line).not.toContain("cleo@acme.example");
      expect(line).not.toContain("token=");
    } finally {
      logged.mockRestore();
    }
  });

  it("an address held in two accounts gets one link that asks which account; the choice must be one of them", async () => {
    const acme = await makeClientAccount(seed, { name: "Acme Ltd" });
    const globex = await makeClientAccount(seed, { name: "Globex" });
    const other = await makeClientAccount(seed, { name: "Initech" });
    const a = await contact(acme, "pat@shared.example", "Pat at Acme");
    const g = await contact(globex, "pat@shared.example", "Pat at Globex");
    const stranger = await contact(other, "someone@initech.example");
    await requestLink(req("/portal/login/request", { email: "pat@shared.example" }));
    expect(sentMailbox.filter((m) => m.to === "pat@shared.example")).toHaveLength(1);
    const t = tokenFromMail("pat@shared.example")!;
    const peek = await peekPortalLink(t.token, await canonical());
    expect(peek?.accounts.map((x) => x.accountName)).toEqual(["Acme Ltd", "Globex"]);
    // No choice: asked again, the link is not spent.
    const none = await verifyLink(req("/portal/login/verify", { token: t.token }));
    expect(location(none)).toBe(`${BASE}/portal/login/magic?token=${encodeURIComponent(t.token)}&error=choose`);
    expect(sessionFrom(none)).toBeNull();
    // Another account's contact, or a staff principal, is not a choice.
    for (const bad of [stranger, seed.admin.principal.id, "not-an-id"]) {
      const r = await verifyLink(req("/portal/login/verify", { token: t.token, account: bad }));
      expect(sessionFrom(r)).toBeNull();
    }
    const v = await verifyLink(req("/portal/login/verify", { token: t.token, account: g }));
    const actor = await portalActorFromToken(sessionFrom(v)!, await canonical());
    expect(actor).toMatchObject({ principalId: g, clientAccountId: globex.id });
    expect(actor?.principalId).not.toBe(a);
  });

  it("carries a return path through the email and the confirm, but only to a portal page", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    await requestLink(req("/portal/login/request", { email: "cleo@acme.example", next: "/portal/r/JOB-1?tab=files" }));
    const t = tokenFromMail("cleo@acme.example")!;
    const mail = [...sentMailbox].reverse().find((m) => m.to === "cleo@acme.example")!;
    expect(mail.text).toContain(`&next=${encodeURIComponent("/portal/r/JOB-1?tab=files")}`);
    for (const [next, lands] of [["//evil.example/x", "/portal"], ["/settings/changes", "/portal"], ["/portal/login/account", "/portal"], ["https://evil.example/portal", "/portal"]]) {
      await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }));
      const u = tokenFromMail("cleo@acme.example")!;
      expect(location(await verifyLink(req("/portal/login/verify", { token: u.token, next: next! })))).toBe(`${BASE}${lands}`);
    }
    expect(location(await verifyLink(req("/portal/login/verify", { token: t.token, next: "/portal/r/JOB-1?tab=files" })))).toBe(`${BASE}/portal/r/JOB-1?tab=files`);
    // Asked again, spent or refused: the sign-in page still knows the page, and never one outside the portal.
    const kept = `&next=${encodeURIComponent("/portal/r/JOB-1?tab=files")}`;
    for (const [asked, carried] of [["/portal/r/JOB-1?tab=files", kept], ["//evil.example/x", ""]]) {
      expect(location(await requestLink(req("/portal/login/request", { email: "cleo@acme.example", next: asked! })))).toBe(`${BASE}/portal/login?sent=1${carried}`);
      expect(location(await verifyLink(req("/portal/login/verify", { token: t.token, next: asked! })))).toBe(`${BASE}/portal/login?error=expired${carried}`);
      expect(location(await passwordSignIn(req("/portal/login/password", { email: "cleo@acme.example", password: "not it", next: asked! })))).toBe(`${BASE}/portal/login?error=password${carried}`);
    }
  });

  it("the confirm POST must come from the portal's own origin (login CSRF)", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }));
    const t = tokenFromMail("cleo@acme.example")!;
    const r = await verifyLink(req("/portal/login/verify", { token: t.token }, { origin: "https://evil.example" }));
    expect(r.status).toBe(403);
    expect(sessionFrom(r)).toBeNull();
    expect(await peekPortalLink(t.token, await canonical())).not.toBeNull();
    const asked = await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }, { origin: "https://evil.example" }));
    expect(asked.status).toBe(403);
  });

  it("is limited per address in the database and per IP in the process", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    for (let i = 0; i < 7; i++) await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }));
    expect(sentMailbox.filter((m) => m.to === "cleo@acme.example")).toHaveLength(5);
    clearSentMailbox();
    const ip = freshIp();
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await requestLink(req("/portal/login/request", { email: `x${i}@nobody.example` }, { ip }))).status);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
  });

  it("mails only the exact stored address: another spelling of the same mailbox gets nothing", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "pat@corp.example");
    for (const variant of ["pat+x@corp.example", "Pat <pat@corp.example>", "pat@corp.example,eve@evil.example"]) {
      await requestLink(req("/portal/login/request", { email: variant }));
    }
    expect(sentMailbox).toHaveLength(0);
    await requestLink(req("/portal/login/request", { email: " PAT@corp.example " }));
    expect(sentMailbox.map((m) => m.to)).toEqual(["pat@corp.example"]);
  });

  it("a staff member's address never reaches a staff principal through the portal, even when they are also a client", async () => {
    const acme = await makeClientAccount(seed);
    const asClient = await contact(acme, "admin@test.example", "Ada as a client");
    const s = await signInByLink("admin@test.example");
    const actor = await portalActorFromToken(s!, await canonical());
    expect(actor?.principalId).toBe(asClient);
    expect(actor?.principalId).not.toBe(seed.admin.principal.id);
  });
});

describe("sessions: portal and staff credentials are never interchangeable", () => {
  beforeEach(portalOn);

  it("the cookie is its own name, path /portal, host-only, HttpOnly and Lax", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }));
    const v = await verifyLink(req("/portal/login/verify", { token: tokenFromMail("cleo@acme.example")!.token }));
    const c = setCookie(v);
    expect(c).toMatch(new RegExp(`^${PORTAL_COOKIE}=pss_`));
    expect(c).toMatch(/; Path=\/portal(;|$)/);
    expect(c).toMatch(/; HttpOnly/);
    expect(c).toMatch(/; SameSite=Lax/);
    expect(c).not.toMatch(/Domain=/i);
    expect(PORTAL_COOKIE).not.toBe("sechura_session");
  });

  it("a portal token is refused by the staff session, the API and the MCP gate; staff tokens, API keys and public-link tokens are refused by the portal", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const portal = (await signInByLink("cleo@acme.example"))!;
    expect(await actorFromSessionToken(portal)).toBeNull();
    expect(await actorFromSessionToken(portal.replace(/^pss_/, "ses_"))).toBeNull();
    const api = await authenticate(new Request(`${BASE}/api/v1/boards`, { headers: { authorization: `Bearer ${portal}`, "x-forwarded-for": freshIp() } }));
    expect(api).toBeInstanceOf(Response);
    expect((api as Response).status).toBe(401);

    const staff = await withCommandTx((tx) => createSession(tx, seed.admin.principal.id, "magic_link"));
    const origin = await canonical();
    expect(await portalActorFromToken(staff.token, origin)).toBeNull();
    expect(await portalActorFromToken(staff.token.replace(/^ses_/, "pss_"), origin)).toBeNull();
    expect(await portalActorFromToken("swk_" + "a".repeat(32), origin)).toBeNull();
    expect(await portalActorFromToken("A".repeat(43), origin)).toBeNull(); // a public link token's shape
  });

  it("a staff session cookie, alone on a portal request, signs nobody in", async () => {
    const staff = await withCommandTx((tx) => createSession(tx, seed.admin.principal.id, "magic_link"));
    const r = await accountPassword(req("/portal/login/account/password", { password: "x".repeat(20) }, { cookie: `${SESSION_COOKIE}=${staff.token}` }));
    expect(location(r)).toBe(`${BASE}/portal/login`);
    const smuggled = await accountPassword(req("/portal/login/account/password", { password: "x".repeat(20) }, { cookie: `${PORTAL_COOKIE}=${staff.token}` }));
    expect(location(smuggled)).toBe(`${BASE}/portal/login`);
  });

  it("a client principal never resolves on the staff path, even holding a staff session row", async () => {
    const acme = await makeClientAccount(seed);
    const cleo = await contact(acme, "cleo@acme.example");
    const forged = await withCommandTx((tx) => createSession(tx, cleo, "magic_link"));
    expect(await actorFromSessionToken(forged.token)).toBeNull();
  });

  it("dies with the contact's deactivation, the account's archiving, an expiry, and logout", async () => {
    const acme = await makeClientAccount(seed, { key: "acme" });
    const cleo = await contact(acme, "cleo@acme.example");
    const origin = await canonical();
    let s = (await signInByLink("cleo@acme.example"))!;
    await withCommandTx((tx) => setClientContactActive(tx, seed.admin, { principalId: cleo, active: false }));
    expect(await portalActorFromToken(s, origin)).toBeNull();
    await withCommandTx((tx) => setClientContactActive(tx, seed.admin, { principalId: cleo, active: true }));
    s = (await signInByLink("cleo@acme.example"))!;
    await applyNow(seed.admin, { operations: [{ op: "archive_client_account", key: "acme" }] });
    expect(await portalActorFromToken(s, origin)).toBeNull();
    expect(await signInByLink("cleo@acme.example")).toBeNull(); // no link for an archived account's contact
    await applyNow(seed.admin, { operations: [{ op: "restore_client_account", key: "acme" }] });
    s = (await signInByLink("cleo@acme.example"))!;
    await withCommandTx((tx) => tx.execute(sql`UPDATE portal_session SET expires_at = now() - interval '1 second'`));
    expect(await portalActorFromToken(s, origin)).toBeNull();
    s = (await signInByLink("cleo@acme.example"))!;
    const out = await logout(req("/portal/login/logout", {}, { cookie: `${PORTAL_COOKIE}=${s}` }));
    expect(out.status).toBe(303);
    expect(setCookie(out)).toMatch(new RegExp(`^${PORTAL_COOKIE}=;.*Path=/portal`));
    expect(await portalActorFromToken(s, origin)).toBeNull();
  });

  it("stores only the token's digest", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const s = (await signInByLink("cleo@acme.example"))!;
    const stored = await withReadSnapshot((tx) => rows<{ id: string }>(tx, sql`SELECT id FROM portal_session`));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.id).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0]!.id).not.toContain(s);
    const links = await withReadSnapshot((tx) => rows<{ id: string }>(tx, sql`SELECT id FROM portal_magic_link`));
    for (const l of links) expect(l.id).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("custom domains (O-6): links and cookies from a verified host, never the Host header", () => {
  beforeEach(portalOn);
  const PORTAL_HOST = "portal.acme-firm.example";

  async function verifiedHost(): Promise<Id> {
    const h = await withCommandTx((tx) => addPortalHost(tx, seed.admin, PORTAL_HOST));
    const v = await verifyPortalHost(seed.admin, h.id, async () => [BASE_HOST.split(":")[0]!]);
    expect(v.verifiedAt).not.toBeNull();
    return h.id;
  }

  it("an unknown or unverified Host gets 404 and no link; a spoofed Host never lands in an email", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    for (const host of ["evil.example", PORTAL_HOST]) {
      const r = await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }, { host }));
      expect(r.status, host).toBe(404);
    }
    await withCommandTx((tx) => addPortalHost(tx, seed.admin, PORTAL_HOST)); // added, not verified
    expect((await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }, { host: PORTAL_HOST }))).status).toBe(404);
    expect(sentMailbox).toHaveLength(0);
  });

  it("verification needs the host's CNAME to name this instance; a wrong one stays unverified", async () => {
    const h = await withCommandTx((tx) => addPortalHost(tx, seed.admin, PORTAL_HOST));
    const wrong = await verifyPortalHost(seed.admin, h.id, async () => ["elsewhere.example"]);
    expect(wrong.verifiedAt).toBeNull();
    expect(wrong.lastError).toMatch(/CNAME/);
    const failed = await verifyPortalHost(seed.admin, h.id, async () => { throw Object.assign(new Error("queryCname ENODATA"), { code: "ENODATA" }); });
    expect(failed.verifiedAt).toBeNull();
    const member = await makePrincipal(seed);
    await expect(withCommandTx((tx) => addPortalHost(tx, member, "x.example.com"))).rejects.toMatchObject({ code: "forbidden" });
    await expect(withCommandTx((tx) => addPortalHost(tx, seed.admin, BASE_HOST.split(":")[0]!))).rejects.toMatchObject({ code: "validation" });
    for (const bad of ["127.0.0.1", "http://x.example", "x.example:443", "no-dot", "a..b.example", "*.acme.example"])
      await expect(withCommandTx((tx) => addPortalHost(tx, seed.admin, bad)), bad).rejects.toMatchObject({ code: "validation" });
  });

  it("on a verified host the email's link, the redirect and the session all name that host", async () => {
    const hostId = await verifiedHost();
    const acme = await makeClientAccount(seed);
    const cleo = await contact(acme, "cleo@acme.example");
    const hit = { host: PORTAL_HOST };
    const r = await requestLink(req("/portal/login/request", { email: "cleo@acme.example" }, hit));
    expect(location(r)).toBe(`http://${PORTAL_HOST}/portal/login?sent=1`);
    const t = tokenFromMail("cleo@acme.example")!;
    expect(t.url.startsWith(`http://${PORTAL_HOST}/portal/login/magic?token=`)).toBe(true);
    // The link answers only on the host it was built for.
    const elsewhere = await verifyLink(req("/portal/login/verify", { token: t.token }));
    expect(sessionFrom(elsewhere)).toBeNull();
    const v = await verifyLink(req("/portal/login/verify", { token: t.token }, hit));
    expect(location(v)).toBe(`http://${PORTAL_HOST}/portal`);
    const s = sessionFrom(v)!;
    const here = await withReadSnapshot((tx) => resolvePortalOrigin(tx, PORTAL_HOST));
    expect(here).toMatchObject({ hostId, origin: `http://${PORTAL_HOST}` });
    expect(await portalActorFromToken(s, here!)).toMatchObject({ principalId: cleo });
    // The same session presented on the canonical host answers nothing.
    expect(await portalActorFromToken(s, await canonical())).toBeNull();
  });

  it("removing a host ends the sessions minted on it", async () => {
    const hostId = await verifiedHost();
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const s = (await signInByLink("cleo@acme.example", { host: PORTAL_HOST }))!;
    expect(s).toBeTruthy();
    const { removePortalHost } = await import("./hosts");
    await withCommandTx((tx) => removePortalHost(tx, seed.admin, hostId));
    expect(await withReadSnapshot((tx) => resolvePortalOrigin(tx, PORTAL_HOST))).toBeNull();
    const n = await withReadSnapshot((tx) => one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM portal_session`));
    expect(n?.n).toBe(0);
  });
});

describe("the optional password (argon2, lockout in the database)", () => {
  beforeEach(portalOn);
  const PW = "correct horse battery staple";

  async function signedIn(email: string, account?: Id) {
    const s = await signInByLink(email, {}, account);
    return { cookie: `${PORTAL_COOKIE}=${s}`, token: s! };
  }
  const tryPassword = (email: string, password: string, ip = freshIp()) =>
    passwordSignIn(req("/portal/login/password", { email, password }, { ip }));

  it("is off until an admin allows it; turning it off removes every client password", async () => {
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const { cookie } = await signedIn("cleo@acme.example");
    const refused = await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie }));
    expect(location(refused)).toMatch(/error=/);
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, true));
    const ok = await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie }));
    expect(location(ok)).toMatch(/saved=1/);
    const stored = await withReadSnapshot((tx) => rows<{ h: string }>(tx, sql`SELECT password_hash AS h FROM portal_password`));
    expect(stored[0]!.h.startsWith("$argon2id$")).toBe(true);
    expect(sessionFrom(await tryPassword("cleo@acme.example", PW))).toBeTruthy();
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, false));
    expect(sessionFrom(await tryPassword("cleo@acme.example", PW))).toBeNull();
    expect((await withReadSnapshot((tx) => rows(tx, sql`SELECT 1 FROM portal_password`)))).toHaveLength(0);
  });

  it("locks after 5 wrong guesses even for the right password, whatever the address of the guesser", async () => {
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, true));
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const { cookie } = await signedIn("cleo@acme.example");
    await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie }));
    for (let i = 0; i < 5; i++) expect(sessionFrom(await tryPassword("cleo@acme.example", "wrong password " + i))).toBeNull();
    const locked = await tryPassword("cleo@acme.example", PW);
    expect(sessionFrom(locked)).toBeNull();
    expect(location(locked)).toBe(`${BASE}/portal/login?error=password`);
    await withCommandTx((tx) => tx.execute(sql`UPDATE portal_password SET locked_until = now() - interval '1 second'`));
    expect(sessionFrom(await tryPassword("cleo@acme.example", PW))).toBeTruthy();
  });

  it("answers an unknown address, a staff admin's break-glass password and a wrong password alike", async () => {
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, true));
    const { setOwnBreakGlassPassword } = await import("@/lib/auth/password");
    await withCommandTx((tx) => setOwnBreakGlassPassword(tx, seed.admin, PW));
    const answers = await Promise.all([tryPassword("nobody@acme.example", PW), tryPassword("admin@test.example", PW)]);
    for (const a of answers) {
      expect(sessionFrom(a)).toBeNull();
      expect(location(a)).toBe(`${BASE}/portal/login?error=password`);
    }
  });

  it("a client's portal password never signs in to the staff app", async () => {
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, true));
    const acme = await makeClientAccount(seed);
    await contact(acme, "admin@test.example", "Ada as a client");
    const { cookie } = await signedIn("admin@test.example");
    await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie }));
    const { signInWithPassword } = await import("@/lib/auth/password");
    expect(await signInWithPassword("admin@test.example", PW)).toEqual({ ok: false, locked: false, principalId: null });
  });

  it("two identities of one address each keep their own password, and may not share one", async () => {
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, true));
    const acme = await makeClientAccount(seed);
    const globex = await makeClientAccount(seed);
    const a = await contact(acme, "pat@shared.example");
    const g = await contact(globex, "pat@shared.example");
    const asA = await signedIn("pat@shared.example", a);
    const asG = await signedIn("pat@shared.example", g);
    await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie: asA.cookie }));
    const same = await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie: asG.cookie }));
    expect(location(same)).toMatch(/error=/);
    await accountPassword(req("/portal/login/account/password", { password: PW + " globex" }, { cookie: asG.cookie }));
    const origin = await canonical();
    expect((await portalActorFromToken(sessionFrom(await tryPassword("pat@shared.example", PW))!, origin))?.principalId).toBe(a);
    expect((await portalActorFromToken(sessionFrom(await tryPassword("pat@shared.example", PW + " globex"))!, origin))?.principalId).toBe(g);
  });

  it("setting one needs a recent sign-in and the shared policy", async () => {
    await withCommandTx((tx) => setPortalPasswordAllowed(tx, seed.admin, true));
    const acme = await makeClientAccount(seed);
    await contact(acme, "cleo@acme.example");
    const { cookie } = await signedIn("cleo@acme.example");
    expect(location(await accountPassword(req("/portal/login/account/password", { password: "short" }, { cookie })))).toMatch(/error=/);
    await withCommandTx((tx) => tx.execute(sql`UPDATE portal_session SET authed_at = now() - interval '2 hours'`));
    expect(location(await accountPassword(req("/portal/login/account/password", { password: PW }, { cookie })))).toMatch(/error=/);
    expect((await withReadSnapshot((tx) => rows(tx, sql`SELECT 1 FROM portal_password`)))).toHaveLength(0);
  });
});

describe("branding (logo, accent within the den register) and the portal's headers", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

  it("an admin sets the name and accent (clamped); a member can't", async () => {
    const s = await withCommandTx((tx) => setPortalBranding(tx, seed.admin, { displayName: "Acme Facilities", accent: "#FF0000" }));
    expect(s.displayName).toBe("Acme Facilities");
    expect(s.accent).toMatch(/^#[0-9A-F]{6}$/);
    expect(s.accent).not.toBe("#FF0000");
    await expect(withCommandTx((tx) => setPortalBranding(tx, seed.admin, { accent: "red;}body{" }))).rejects.toMatchObject({ code: "validation" });
    await expect(withCommandTx((tx) => setPortalBranding(tx, seed.admin, { displayName: "Two\nLines" }))).rejects.toMatchObject({ code: "validation" });
    const member = await makePrincipal(seed);
    await expect(withCommandTx((tx) => setPortalBranding(tx, member, { displayName: "x" }))).rejects.toMatchObject({ code: "forbidden" });
  });

  it("the logo is a raster image judged by its bytes, served by hash with nosniff and a sandbox", async () => {
    await expect(withCommandTx((tx) => setPortalLogo(tx, seed.admin, new TextEncoder().encode("<svg onload=alert(1)>")))).rejects.toMatchObject({ code: "validation" });
    await expect(withCommandTx((tx) => setPortalLogo(tx, seed.admin, new Uint8Array(600 * 1024).fill(0xff)))).rejects.toMatchObject({ code: "validation" });
    const s = await withCommandTx((tx) => setPortalLogo(tx, seed.admin, PNG));
    const r = await logo(new Request(`${BASE}/portal/login/logo?h=${s.logo!.sha256}`));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    expect((await logo(new Request(`${BASE}/portal/login/logo?h=${"0".repeat(64)}`))).status).toBe(404);
    expect((await logo(new Request(`${BASE}/portal/login/logo?h=../../etc/passwd`))).status).toBe(404);
  });

  it("every /portal response is unindexed, uncached, unreferred and unframeable (the logo alone is cacheable)", async () => {
    for (const path of ["/portal", "/portal/login", "/portal/login/magic?token=plk_x", "/portal/login/account"]) {
      const r = await proxy(new NextRequest(`${BASE}${path}`));
      expect(r.headers.get("x-robots-tag"), path).toContain("noindex");
      expect(r.headers.get("cache-control"), path).toBe("no-store");
      expect(r.headers.get("referrer-policy"), path).toBe("no-referrer");
      expect(r.headers.get("x-frame-options"), path).toBe("DENY");
      expect(r.headers.get("content-security-policy"), path).toContain("frame-ancestors 'none'");
    }
    expect((await proxy(new NextRequest(`${BASE}/portal/login/logo?h=x`))).headers.get("cache-control")).toBeNull();
  });
});

it("E25: an incomplete multipart body is a controlled refusal on every form route", async () => {
  await portalOn();
  await contact(await makeClientAccount(seed), "cleo@acme.example");
  const token = await signInByLink("cleo@acme.example");
  expect(token).toBeTruthy();
  const routes = {
    requestLink, verifyLink, passwordSignIn, accountPassword,
    staffPassword: (await import("@/app/api/auth/password/route")).POST,
    staffRequest: (await import("@/app/api/auth/magic/request/route")).POST,
    staffVerify: (await import("@/app/api/auth/magic/verify/route")).POST,
    approval: (await import("@/app/api/approve/route")).POST,
  };
  for (const [name, post] of Object.entries(routes)) {
    const headers = req("/", {}, { cookie: `${PORTAL_COOKIE}=${token}` }).headers;
    headers.set("content-type", "multipart/form-data; boundary=broken");
    const request = new Request(BASE, { method: "POST", headers, body: "--broken\r\n" });
    expect.soft(await post(request).then((r) => r.status, () => "threw"), name).toBe(400);
  }
});
