import { codefoxAuthConfig, env } from "@/lib/config/env";
import { createSuiteReadHandler } from "@/lib/suite-read/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Asked by Vulpes Library as one reader, with a reader-bound token. */
export const POST = createSuiteReadHandler({
  issuer: () => codefoxAuthConfig()?.issuer ?? null,
  origin: () => env().BASE_URL,
});
