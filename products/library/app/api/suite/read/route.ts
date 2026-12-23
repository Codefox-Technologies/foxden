import { serveSuiteRead } from "@/lib/suite/read";

export const dynamic = "force-dynamic";

/** The reader-bound token Foxden Admin minted is the caller's only credential. */
export function POST(req: Request) {
  return serveSuiteRead(req);
}
