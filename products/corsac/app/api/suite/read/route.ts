import { codefoxAuthConfig, env } from "@/lib/config/env";
import { createSuiteReadHandler } from "@/lib/suite-read/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/suite/read: the suite graph's find and may-see for Corsac's
 * documents, asked by Vulpes Library as one reader with a reader-bound token
 * (`@codefox/shared/contracts/suite-graph.ts`, `auth/reader-token.ts`).
 * Everything it decides is `lib/suite-read/handler.ts`'s.
 */
export const POST = createSuiteReadHandler({
  issuer: () => codefoxAuthConfig()?.issuer ?? null,
  origin: () => env().BASE_URL,
});
