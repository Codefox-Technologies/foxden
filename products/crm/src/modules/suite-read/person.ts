import { eq } from "drizzle-orm";
import { createReaderTokenVerifier, type ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import type { SuiteReadOp } from "@codefox/shared/contracts/suite-graph.ts";
import { codefoxAuthConfig } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { decideAccess } from "@/modules/access/feed";

/**
 * Who is reading, for the suite graph's `/api/suite/read` (Library phase 4):
 * the person a reader-bound token (`@codefox/shared/auth/reader-token.ts`)
 * names, resolved exactly as `createSuiteAwareAuthenticate` resolves the MCP
 * gateway's token. The token is verified for this product and for the
 * operation the body names, once; the person is found strictly by
 * `app_user_id`, never by email; and they must not be switched off here and
 * must be let in by Admin's access decision. Any refusal is null, which the
 * route answers as `unauthorized`, so Library sees nothing and never learns why.
 *
 * An agent identity is a Fennec user like any other and is resolved the same way.
 */

export interface Reader {
  userId: string;
  /** Fennec's own role: what the confidential-document setting reads. */
  role: string;
}

interface ReaderResolverOptions {
  /** CODEFOX_AUTH_ISSUER, or null while central sign-in is not configured. */
  issuer: () => string | null;
  findUser: (id: string) => Promise<{ id: string; role: string; disabledAt: Date | null } | null>;
  /** Codefox Admin's access decision (`decideAccess(...).allow`). */
  allowAccess: (userId: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

function createReaderResolver(opts: ReaderResolverOptions): (bearer: string, op: SuiteReadOp) => Promise<Reader | null> {
  // One verifier per process (per issuer): it holds the JWKS cache and the
  // replay set, so a fresh one per request would forget every jti it saw.
  let verifier: { issuer: string; verify: ReaderTokenVerifier } | null = null;

  return async (bearer, op) => {
    const issuer = opts.issuer();
    if (!issuer) return null;
    if (verifier?.issuer !== issuer) {
      verifier = { issuer, verify: createReaderTokenVerifier({ issuer, appId: "fennec", fetchImpl: opts.fetchImpl }) };
    }
    const result = await verifier.verify(bearer, { op });
    if (!result.ok) return null;

    const user = await opts.findUser(result.claims.app_user_id);
    if (!user || user.disabledAt) return null;
    if (!(await opts.allowAccess(user.id))) return null;
    return { userId: user.id, role: user.role };
  };
}

/** This instance's resolver: its database and Admin's access decision. */
export const resolveReader = createReaderResolver({
  issuer: () => codefoxAuthConfig()?.issuer ?? null,
  findUser: async (id) =>
    (await db.select({ id: users.id, role: users.role, disabledAt: users.disabledAt }).from(users).where(eq(users.id, id)).limit(1))[0] ?? null,
  allowAccess: async (userId) => (await decideAccess(userId)).allow,
});
