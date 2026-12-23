import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/**
 * The attack: asking for a sign-in link for many addresses and reading, from the answer or its time, which of
 * them have an account.
 */

const later: Array<() => Promise<void>> = [];
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (work: () => Promise<void>) => void later.push(work),
}));

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));

const send = vi.hoisted(() => vi.fn());
vi.mock("@codefox/shared/email/resend.ts", async (orig) => ({
  ...(await orig<typeof import("@codefox/shared/email/resend.ts")>()),
  sendResendEmail: send,
}));

const domain = `asked-${randomBytes(3).toString("hex")}.test`;
const KNOWN = `known@${domain}`;
const UNKNOWN = `nobody@${domain}`;

describe("asking for an email sign-in link", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let POST: typeof import("@/app/api/auth/email/start/route").POST;
  let ResendError: typeof import("@codefox/shared/email/resend.ts").ResendError;
  const orgId = newId("org");
  const identityId = newId("idn");

  /** What the browser gets, and nothing the server does afterwards. */
  async function ask(email: string) {
    jar.clear(); // another browser
    const answer = await POST(new Request("http://localhost/api/auth/email/start", { method: "POST", body: new URLSearchParams({ email }) }));
    return { status: answer.status, headers: [...answer.headers], body: await answer.text() };
  }
  const tokens = () => db.select().from(schema.emailLoginTokens).where(eq(schema.emailLoginTokens.email, KNOWN));

  beforeAll(async () => {
    // Env parses once, on first use, so this is set before any import reaches it.
    vi.stubEnv("RESEND_API_KEY", "re_0123456789abcdef");
    vi.stubEnv("RESEND_FROM_EMAIL", "admin@sender.test");
    vi.stubEnv("SIGNIN_ALLOWED_DOMAINS", domain);
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ POST } = await import("@/app/api/auth/email/start/route"));
    ({ ResendError } = await import("@codefox/shared/email/resend.ts"));
    await db.insert(schema.orgs).values({ id: orgId, name: "Client", kind: "client" });
    await db.insert(schema.identities).values({ id: identityId, email: KNOWN, name: "Known", orgId });
  });
  beforeEach(async () => {
    later.length = 0;
    send.mockReset();
    await db.delete(schema.emailLoginTokens).where(eq(schema.emailLoginTokens.email, KNOWN));
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await db.delete(schema.emailLoginTokens).where(eq(schema.emailLoginTokens.email, KNOWN));
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
    vi.unstubAllEnvs();
    await sql.end();
  });

  it("answers before anything that depends on the address, so a mail that never finishes holds nobody up", async () => {
    send.mockReturnValue(new Promise(() => {}));
    const known = await ask(KNOWN);
    expect(known.status).toBe(303);
    expect(send).not.toHaveBeenCalled();
    expect(await tokens()).toHaveLength(0);
    expect(later).toHaveLength(1);

    void later[0]!();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]![0]).toMatchObject({ to: [KNOWN] });
  });

  it("gives an address with no account the identical answer, and mails nothing", async () => {
    const known = await ask(KNOWN);
    const unknown = await ask(UNKNOWN);
    expect(unknown).toEqual(known);
    expect(new Map(known.headers).get("location")).toMatch(/\/signin\?sent=1$/);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    await later[1]!();
    expect(send).not.toHaveBeenCalled();
  });

  it("a failed send changes no answer, leaves no link behind, and is logged without the address or the link", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    send.mockImplementation(async (mail: { to: string[]; text: string }) => {
      const said = `422 ${mail.to[0]} ${mail.text}`;
      throw new ResendError(said, 422, said);
    });
    const known = await ask(KNOWN);
    await later[0]!();
    expect(send).toHaveBeenCalledOnce();
    expect(await tokens()).toHaveLength(0);
    expect(known).toEqual(await ask(UNKNOWN));

    expect(logged).toHaveBeenCalledOnce();
    const line = logged.mock.calls[0]!.join(" ");
    expect(line).toContain("422");
    expect(line).not.toContain(KNOWN);
    expect(line).not.toContain("token=");
  });
});
