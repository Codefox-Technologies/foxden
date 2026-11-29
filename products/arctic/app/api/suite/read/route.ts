import { serveSuiteRead } from "@/lib/suite-read";

export const dynamic = "force-dynamic";

/**
 * The suite graph's find and may-see (Library phase 4, `@codefox/shared/contracts/suite-graph.ts`): Library asks,
 * as one person and with a reader-bound token Codefox Admin minted for them, which Arctic meetings that person may
 * see, or which match a title. `lib/suite-read.ts` is the whole of it; the middleware lets this path through
 * without a session, because the token is the caller's only credential.
 *
 * **Environment.** Arctic has no `config/env.ts`: it reads `process.env` directly in dozens of files, so
 * nothing polices this side of the contract. This route adds no key of
 * its own. It reads `CODEFOX_AUTH_ISSUER` (through `codefoxIssuer` in `lib/deployment.ts`; unset, it answers 503
 * `not_configured`), `APP_URL` (else `PUBLIC_BASE_URL`, through `appBase`) for each record's address,
 * `DATABASE_URL`, and the access feed's keys through `lib/access.ts`.
 */
export function POST(req: Request) {
  return serveSuiteRead(req);
}
