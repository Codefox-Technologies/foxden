import type { SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import { vi } from "vitest";
import type { KeyActor } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import type * as SuiteAuth from "@/lib/mcp/suite-auth";

/**
 * The gateway's per-call token, for tests that drive `/api/suite/tools` end to end. A real token needs Admin's
 * signing keys, so a test mints a JWS-shaped bearer naming the user and swaps in a verifier that reads it back, with:
 *
 *   vi.mock("@/lib/mcp/suite-auth", async (importOriginal) =>
 *     (await import("./helpers/gateway")).withTestGateway(await importOriginal()));
 *
 * Everything after the signature check is the real code. The signature, lifetime and replay checks are tested
 * in `packages/shared`.
 */
export function gatewayToken(userId: string): string {
  const claims = Buffer.from(JSON.stringify({ app_user_id: userId })).toString("base64url");
  return `${claims}.test.unsigned`;
}

const testVerifier = (async (bearer: string) => {
  try {
    const claims = JSON.parse(Buffer.from(bearer.split(".")[0]!, "base64url").toString("utf8")) as Record<string, unknown>;
    return { ok: true, claims: { iat: 1, exp: 61, jti: "test", ...claims } };
  } catch {
    return { ok: false, code: "malformed" };
  }
}) as unknown as SuiteTokenVerifier;

/** The real module, with `resolveSuiteActor` reading `gatewayToken`'s bearers when no verifier is passed. */
export function withTestGateway(real: typeof SuiteAuth): typeof SuiteAuth {
  return {
    ...real,
    resolveSuiteActor: (db, token, verify) => real.resolveSuiteActor(db, token, verify === undefined ? testVerifier : verify),
  };
}

/**
 * Whether a gateway call for this user would resolve now, through the real module: the mock imports this file, so it
 * uses `importActual`.
 */
export async function gatewayActor(db: Database, userId: string): Promise<KeyActor | null> {
  const real = await vi.importActual<typeof SuiteAuth>("@/lib/mcp/suite-auth");
  return real.resolveSuiteActor(db, gatewayToken(userId), testVerifier);
}
