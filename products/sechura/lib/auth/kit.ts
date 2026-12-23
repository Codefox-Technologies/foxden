import { sql } from "drizzle-orm";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { createProductAuth, type PasswordUser } from "@codefox/shared/auth/product-auth.ts";
import { admittedByFeed, decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { recordSecurityEvent } from "@/lib/audit/security";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { one, rows, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { codefoxAuthClient } from "./codefox";
import { clientIp, isSameOrigin } from "./cookies";
import { stampReauthByDigest } from "./reauth";
import { actorFromSessionToken, createSession, destroySession } from "./session";

const principal = pgTable("principal", { id: uuid("id"), email: text("email") });

async function endSessions(where: ReturnType<typeof sql>) {
  return withCommandTx(async (tx) => {
    const ended = await rows<{ principal_id: string }>(tx, sql`DELETE FROM session WHERE ${where} RETURNING principal_id`);
    for (const { principal_id: id } of ended) {
      await recordSecurityEvent(tx, { kind: "session.signed_out", actorId: id, channel: "ui", subjectId: id });
    }
    return ended.length;
  });
}

// The recovery route stays separate, with its durable lockout: only the suite handlers are exposed here.
const auth = createProductAuth<PasswordUser>({
  cookiePrefix: "sechura",
  defaultLanding: "/",
  baseUrl: () => env().BASE_URL,
  db: getDb,
  users: { table: principal, email: principal.email },
  cookies: () => cookies(),
  headers: () => headers(),
  redirect: (url) => redirect(url),
  isSameOrigin,
  clientIp: (req) => clientIp(req.headers),
  mayUsePassword: () => false,
  rateLimit: () => false,
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: codefoxAuthClient,
  decideAccess,
  refreshAccess: refreshAccessNow,
  needsSetup: () => withReadSnapshot(async (tx) => !(await one(tx, sql`SELECT 1 FROM workspace LIMIT 1`))),
  sessions: {
    createSession: (_, id, meta) => withCommandTx((tx) => createSession(tx, id, "codefox", meta)),
    async getSessionUser(_, token) {
      const actor = await actorFromSessionToken(token);
      const person = actor?.principal;
      if (!person?.email || !(await admittedByFeed(person.id, person.kind))) return null;
      return { id: person.id, email: person.email, passwordHash: null };
    },
    async destroySession(_, token) {
      const h = await headers();
      await destroySession(token, { ip: clientIp(h), userAgent: h.get("user-agent") ?? undefined });
    },
    async destroyUserSessions(_, id) {
      await endSessions(sql`principal_id = ${id}`);
    },
    sessionSid: (_, token) => withReadSnapshot(async (tx) => {
      const row = await one<{ codefox_sid: string | null }>(tx, sql`
        SELECT codefox_sid FROM session WHERE id = ${sessionDigest(token)} AND expires_at > now()`);
      return row?.codefox_sid ?? null;
    }),
    destroySessionsBySid: (_, sid) => endSessions(sql`codefox_sid = ${sid} AND method = 'codefox'`),
  },
  async onStepUp(digest, { id }) {
    await withCommandTx(async (tx) => {
      if (!(await stampReauthByDigest(tx, digest, id))) redirect("/login?signed_out=1");
      await recordSecurityEvent(tx, { kind: "reauth.confirmed", actorId: id, channel: "ui", subjectId: id, detail: { method: "codefox" } });
    });
  },
});

export const { codefoxStart, codefoxCallback, codefoxStepUp, codefoxLoginState, logout, backchannelLogout, sessionState } = auth;
