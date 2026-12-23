import { answerSuiteRead, readerVerifierFor } from "@codefox/shared/contracts/suite-read-route.ts";
import { codefoxAuthConfig } from "@/config/env";
import { db } from "@/db/client";
import { findRecords } from "@/modules/suite-read/find";
import { maySee } from "@/modules/suite-read/may-see";
import { readerOf } from "@/modules/suite-read/person";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The suite graph's `find` and `may_see`, for one person. The bearer is a reader-bound token Codefox Admin
 * minted for that person, this product and this operation; `readerOf` finds the person strictly by
 * `app_user_id`, refuses one switched off here, and asks Admin's access decision. Off (503) while central
 * sign-in is not configured. A token or person refusal is `unauthorized`, never why, and a record left out
 * of the answer is a no, never which kind.
 */

const verifierFor = readerVerifierFor("fennec");

export function POST(request: Request): Promise<Response> {
  return answerSuiteRead(request, {
    app: "fennec",
    verify: verifierFor(codefoxAuthConfig()?.issuer),
    answer: async (claims, ask) => {
      const reader = await readerOf(claims.app_user_id);
      if (!reader) return null;
      return ask.op === "find" ? findRecords(db, reader, ask) : maySee(db, reader, ask);
    },
  });
}
