/**
 * Events to Fennec (design §14): a room's visits, its questions and the versions it
 * publishes, for a room linked to a Fennec deal, on `@codefox/shared/contracts/library-fennec.ts`. Kinds
 * `library.deliver.fennec.room-visit`, `.room-question` and `.document-sent`, each built when the lane
 * sends it (so a visit carries what it is by then) and posted to Fennec's `FENNEC_LIBRARY_EVENTS_PATH`,
 * signed over the exact bytes with the pair's secret. The job's id is the event's id, the same on every
 * try, and Fennec takes each id once. A 2xx is delivered; anything else is tried again, on the suite's
 * backoff, and when one gets through after failures every one waiting on a backoff is tried at once, as
 * the old data room did: Fennec is back. A job whose reason has gone (a visit a room's retention removed, a
 * version withdrawn, the pair switched off) sends nothing.
 *
 * One kind reads rather than sends: `library.deliver.fennec.space-logo` copies a linked space's Fennec company's
 * brand-kit logo into `space_logos` (lib/spaces/logo.ts), tried again while Fennec does not answer.
 */
import { FENNEC_LIBRARY_EVENTS_PATH, signLibraryToFennec, type LibraryToFennecEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { sql } from "drizzle-orm";
import { fennecPeer } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { questionEvent } from "@/lib/integrations/fennec/questions";
import { sentEvent } from "@/lib/integrations/fennec/sent";
import { visitEvent } from "@/lib/integrations/fennec/visits";
import { readRecordLogo, SPACE_LOGO_JOB } from "@/lib/spaces/logo";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Posts one event, or throws to be tried again. */
export async function postToFennec(event: LibraryToFennecEvent, fetchImpl: typeof fetch = fetch): Promise<void> {
  const peer = fennecPeer();
  if (!peer) throw new Error("Fennec is not connected (LIBRARY_FENNEC_SECRET and FENNEC_ORIGIN)");
  const body = JSON.stringify(event);
  let res: Response;
  try {
    res = await fetchImpl(`${peer.origin}${FENNEC_LIBRARY_EVENTS_PATH}`, { method: "POST", headers: signLibraryToFennec(body, peer.secret), body, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    // The error's name only: a raw error can carry the URL.
    throw new Error(`Fennec unreachable (${err instanceof Error ? err.name : "transport_error"})`);
  }
  if (!res.ok) {
    const answer = (await res.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(`Fennec answered ${res.status} (${typeof answer?.error === "string" ? answer.error.slice(0, 40) : "no code"})`);
  }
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
