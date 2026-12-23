import { serveSuiteRead } from "@/lib/suite-read";

export const dynamic = "force-dynamic";

/**
 * Library asks as one person, with a reader-bound token Admin minted for them, which meetings that person may
 * see. The proxy lets this path through without a session: the token is the only credential.
 */
export function POST(req: Request) {
  return serveSuiteRead(req);
}
