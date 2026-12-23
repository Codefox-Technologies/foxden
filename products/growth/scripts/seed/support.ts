import { and, asc, eq, ne } from "drizzle-orm";
import { enrolments, enrolmentSteps, mentions, sequences } from "@/lib/db/schema";
import { handToSupport } from "@/lib/listening/support";
import { supportHolds } from "@/lib/outbound/engine/support";
import { culpeoLink, readPracticeTalking, writePracticeTalking } from "@/lib/outbound/practice-culpeo";
import type { SeedCtx } from "./ctx";

/**
 * The product's own functions against the practice Culpeo (`CULPEO_FAKE_DIR`): without it nothing is
 * written, and a seed never opens a conversation in a real Culpeo. Made once: a second run changes
 * nothing.
 */
const HOUR = 3_600_000;

export async function seedSupport({ db, tamsin, now }: SeedCtx): Promise<void> {
  const dir = culpeoLink()?.practice;
  if (!dir) return;
  const [unhappy] = await db
    .select({ id: mentions.id, support: mentions.support })
    .from(mentions)
    .where(and(eq(mentions.source, "bluesky"), eq(mentions.remoteId, "practice:bluesky:rowan-hale:3lseed3")))
    .limit(1);
  if (unhappy && !unhappy.support) {
    const done = await handToSupport(db, tamsin, unhappy.id, { note: "Their install is booked for the 14th. Can the fitting team ring them?" }, new Date(now.getTime() - 4 * HOUR));
    if ("error" in done) throw new Error(`Hand to support: ${done.error}`);
  }

  if (Object.keys(readPracticeTalking(dir)).length) return;
  // Never the calls story's people, whose steps its own passes left exactly as that story tells them.
  const [next] = await db
    .select({ id: enrolmentSteps.id, dueAt: enrolmentSteps.dueAt, address: enrolments.address })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
    .where(and(eq(enrolmentSteps.kind, "email"), eq(enrolmentSteps.state, "due"), eq(enrolments.state, "active"), eq(sequences.state, "live"), ne(sequences.name, "Cold stores, every channel")))
    .orderBy(asc(enrolmentSteps.dueAt), asc(enrolmentSteps.id))
    .limit(1);
  if (!next?.address) return;
  writePracticeTalking(dir, { [next.address]: new Date(now.getTime() - 26 * HOUR).toISOString() });
  // The engine's own look, at the moment the email would have gone.
  await supportHolds(db, next.id, new Date(Math.max(now.getTime(), next.dueAt.getTime())));
}
