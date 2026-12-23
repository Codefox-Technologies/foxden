import { serveSuiteRead } from "@/lib/suite/read";

export const dynamic = "force-dynamic";

/**
 * The reader-bound token Foxden Admin minted is the caller's only credential; it answers which records that
 * one person may see.
 */
export function POST(req: Request): Promise<Response> {
  return serveSuiteRead(req);
}
