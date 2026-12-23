import { and, desc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { retryJob, type JobKind } from "./service";

/** A failed job runs again by itself; a `dead` one has spent its attempts and waits for a person. */

const UNDONE: Partial<Record<JobKind, string>> = {
  "email.send": "An email was not sent",
  "email.completion": "The completed copy was not sent",
  "seal.terminal": "The document is not sealed",
  "seal.timestamp": "The seal has no trusted timestamp",
  "chain.anchor": "The audit trail was not anchored",
  "webhook.deliver": "A webhook was not told",
  "suite.notify": "The connected apps were not told",
  "library.file": "The signed copy was not filed in Documents",
  "bulk.send": "A row was not sent",
};

export type StuckSubject = { documentId: string } | { batchId: string };

interface StuckJob {
  id: string;
  undone: string;
}

export async function stuckWork(dbx: DbOrTx, subject: StuckSubject): Promise<StuckJob[]> {
  const about =
    "documentId" in subject
      ? // A webhook delivery nests the event body, and its document, one level down.
        sql`coalesce(${jobOutbox.payload}->>'documentId', ${jobOutbox.payload}->'payload'->>'documentId') = ${subject.documentId}`
      : sql`${jobOutbox.payload}->>'batchId' = ${subject.batchId}`;
  const rows = await dbx
    .select({ id: jobOutbox.id, kind: jobOutbox.kind })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.status, "dead"), about))
    .orderBy(desc(jobOutbox.runAt));
  return rows.map((r) => ({ id: r.id, undone: UNDONE[r.kind as JobKind] ?? "Something did not finish" }));
}

export async function retryStuckWork(dbx: DbOrTx, subject: StuckSubject): Promise<void> {
  for (const job of await stuckWork(dbx, subject)) await retryJob(dbx, job.id);
}
