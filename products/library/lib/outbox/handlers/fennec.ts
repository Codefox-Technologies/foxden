/**
 * Each event is built when the lane sends it, so a visit carries what it is by then. The job's id is the
 * event's id on every try, and Fennec takes each id once.
 */
import { type LibraryToFennecEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { roomTell } from "@codefox/shared/suite/fennec-messages.ts";
import { sql } from "drizzle-orm";
import { fennecPeer } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { questionEvent } from "@/lib/integrations/fennec/questions";
import { sentEvent } from "@/lib/integrations/fennec/sent";
import { visitEvent } from "@/lib/integrations/fennec/visits";
import { readRecordLogo, SPACE_LOGO_JOB } from "@/lib/spaces/logo";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function postToFennec(event: LibraryToFennecEvent, fetchImpl: typeof fetch = fetch): Promise<void> {
  const peer = fennecPeer();
  if (!peer) throw new Error("Fennec is not connected (LIBRARY_FENNEC_SECRET and FENNEC_ORIGIN)");
  const sent = await askPeer(roomTell, event, { from: "library", to: "fennec", peer, timeoutMs: 15_000, fetchImpl });
  if (sent.ok) return;
  // The reason only: a raw error can carry the URL.
  if (sent.why !== "status") throw new Error(`Fennec unreachable (${sent.why})`);
  const answer = sent.body as { error?: unknown } | undefined;
  throw new Error(`Fennec answered ${sent.status} (${typeof answer?.error === "string" ? answer.error.slice(0, 40) : "no code"})`);
}

/** One event got through after failures: Fennec is back, so every Fennec delivery waiting on a backoff is tried now. */
async function cameBack(db: Db): Promise<void> {
  await db.execute(sql`UPDATE job_outbox SET run_at = now() WHERE kind LIKE 'library.deliver.fennec.%' AND status = 'failed' AND run_at > now()`);
}

export function fennecHandlers(opts: { fetchImpl?: typeof fetch } = {}): DeliveryHandlers {
  const send =
    (build: (db: Db, payload: Record<string, unknown>, id: string) => Promise<LibraryToFennecEvent | null>): DeliveryJob =>
    async (payload, { db, job }) => {
      if (!fennecPeer()) return;
      const event = await build(db, payload, job.id);
      if (!event) return;
      await postToFennec(event, opts.fetchImpl);
      if (job.attempts > 1) await cameBack(db);
    };
  return {
    jobs: {
      "library.deliver.fennec.room-visit": send((db, p, id) => visitEvent(db, str(p.organisationId), str(p.visitId), { id })),
      "library.deliver.fennec.room-question": send((db, p, id) => questionEvent(db, str(p.organisationId), str(p.questionId), { id })),
      "library.deliver.fennec.document-sent": send((db, p, id) =>
        sentEvent(db, { organisationId: str(p.organisationId), roomId: str(p.roomId), itemId: str(p.itemId), versionId: str(p.versionId), by: str(p.by), at: str(p.at) }, { id }),
      ),
      [SPACE_LOGO_JOB]: async (p, { db }) => {
        if (!fennecPeer()) return;
        await readRecordLogo(db, str(p.organisationId), str(p.spaceId), { fetchImpl: opts.fetchImpl });
      },
    },
    periodic: [],
  };
}

const live = fennecHandlers();
export const jobs: DeliveryHandlers["jobs"] = live.jobs;
export const periodic: DeliveryHandlers["periodic"] = live.periodic;
