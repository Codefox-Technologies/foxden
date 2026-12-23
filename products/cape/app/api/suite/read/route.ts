import { serveSuiteRead } from "@/lib/suite-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Another product's studio asks as one person, with a reader-bound token Foxden Admin minted for them: the only
 * credential.
 */
export function POST(req: Request) {
  return serveSuiteRead(req);
}
