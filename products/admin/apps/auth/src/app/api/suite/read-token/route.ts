import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { authenticateMintCall } from "@/modules/suite-read/auth";
import { mintReaderTokens } from "@/modules/suite-read/mint";

/**
 * `POST /api/suite/read-token`: Library's server asks for reader-bound tokens
 * (`codefox-read+jwt`) for one person, one per product and operation, signed
 * with Library's feed secret as the AI gateway's calls are. The gate is
 * `modules/suite-read/auth.ts`, the minting `modules/suite-read/mint.ts`, and
 * the wire is `@codefox/shared/contracts/suite-graph.ts`.
 *
 * Off the products' sign-in path: Library gives this call
 * `LIBRARY_SUITE_TIMEOUT_MS` and reads no answer as nothing visible, so an
 * outage here hides suite cards and never keeps anyone out of Library.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const call = await authenticateMintCall(request);
  if (!call.ok) {
    // Content-free, like the gateway's line: the code and status, never the
    // body, the person, the headers or the signature.
    console.warn(`[suite-read] refused code=${call.error} status=${call.status}`);
    return NextResponse.json({ error: call.error }, { status: call.status });
  }
  return NextResponse.json(await mintReaderTokens(db, call.requester, call.request));
}
