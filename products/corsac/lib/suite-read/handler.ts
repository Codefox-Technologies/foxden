import { parseRecordRef, type SuiteRecordRef } from "@codefox/shared/contracts/suite-graph.ts";
import { answerSuiteRead, readerVerifierFor } from "@codefox/shared/contracts/suite-read-route.ts";
import { db, type DbOrTx } from "@/lib/db/client";
import { findDocuments } from "./find";
import { maySeeDocuments } from "./may-see";
import { suiteReader } from "./person";

/**
 * Off (503) until CODEFOX_AUTH_ISSUER is set: the token is verified against that issuer's keys. The token must
 * name the same operation as the body, and it is spent here; any other token is `unauthorized`. The person
 * must be Corsac's own (`suiteReader`). A document left out is a no, and Library never learns why.
 */

interface SuiteReadHandlerOptions {
  /** Null while central sign-in is not configured. */
  issuer: () => string | null;
  origin: () => string;
  fetchImpl?: typeof fetch;
  decide?: Parameters<typeof suiteReader>[2];
  dbx?: DbOrTx;
}

export function createSuiteReadHandler(opts: SuiteReadHandlerOptions): (request: Request) => Promise<Response> {
  const verifierFor = readerVerifierFor("corsac", opts.fetchImpl);

  return (request) =>
    answerSuiteRead(request, {
      app: "corsac",
      verify: verifierFor(opts.issuer()),
      answer: async (claims, read) => {
        const dbx = opts.dbx ?? db;
        // A person Corsac does not let read is answered nothing, not refused.
        const reader = await suiteReader(dbx, claims.app_user_id, opts.decide);
        if (!reader) return [];
        const origin = opts.origin();
        return read.op === "find"
          ? findDocuments(dbx, reader, read.q, read.limit, origin)
          : maySeeDocuments(
              dbx,
              reader,
              read.refs.map((r) => parseRecordRef("corsac", r)).filter((r): r is SuiteRecordRef => r !== null),
              origin,
            );
      },
    });
}
