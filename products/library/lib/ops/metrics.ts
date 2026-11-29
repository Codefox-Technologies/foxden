/**
 * What is measured (design §15.5), read from the database in a handful of aggregate queries, plus the
 * edit acknowledgement the collab service keeps in memory (its `/metrics`). `/api/ops/metrics` serves
 * it, and `alerts.ts` holds each number to its threshold. The monitor asks every minute, so every query
 * here reads an index or a small table: `doc_state` (one row per page ever live), the open clashes,
 * the unfinished jobs, and the two partial indexes of migration 0011 (flagged versions, files not
 * scanned). Nothing reads page text.
 *
 * Counted across every organisation on the install: the numbers are the operator's, never a reader's,
 * so the route is not public (deploy/nginx-library.conf keeps `/api/ops/` to the box).
 */
import { sql } from "drizzle-orm";
import { gateSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import type { NotScannedReason, RenderError } from "@/lib/db/schema";
import { EXTRACT_JOB } from "@/lib/files/jobs";
import { DIGEST_KIND } from "@/lib/notifications/digest";
import { topicOf, type Topic } from "@/lib/notifications/topics";
import { DESTINATIONS, destinationOf, type Destination } from "@/lib/outbox/jobs";
import type { WriteEvent } from "@/lib/write/events";
import { readCounters, type Counter } from "./counters";

/** §15.4: the update log is compacted past 10,000 updates (collab/service.ts's `COMPACT_AFTER`, pinned to this by a test). */
export const COMPACTION_POINT = 10_000;

/**
 * The write path's events (lib/write/events.ts) that nothing delivers yet: a record in `job_outbox`, counted
 * apart, never as a backlog, and pruned after `LIBRARY_OUTBOX_RETENTION_DAYS` (lib/ops/outbox.ts). A kind
 * leaves this list in the change that starts delivering it. Phase 3's notice lane consumes all four
 * (`CONSUMED_EVENTS`, lib/outbox/jobs.ts, 0033), so none waits now; they count under `notice`.
 */
export const AWAITING_CONSUMER = [] as const satisfies readonly WriteEvent[];

export interface AckMetrics {
  /** Acknowledgements since the collab service started; the percentiles cover the last 10,000. */
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface DeliveryBacklog {
  waiting: number;
  oldestWaitMinutes: number | null;
  retrying: number;
  givenUp: number;
}

export interface OpsMetrics {
  /** Receipt to acknowledgement of each edit, from the collab service; null where none is named (dev), "unreachable" when it did not answer. */
  ack: AckMetrics | null | "unreachable";
  updateLog: { bytes: number; pagesPastCompaction: number; largestUncompacted: number };
  clashes: { open: number; oldestHours: number | null };
  extraction: {
    /** File versions whose extraction job has not finished (queued, retrying or running). */
    waiting: number;
    oldestWaitMinutes: number | null;
    failed24h: number;
    givenUp: number;
    /** File versions not scanned and held for it, by why (a picture or a film is never held for it). */
    notScanned: Partial<Record<NotScannedReason, number>>;
    notScanned24h: number;
  };
  /** Versions holding a credential-shaped value (docs, and files whose scan found one); files not scanned are counted above. */
  credentials: { flagged: number; flagged24h: number };
  outbox: {
    waiting: number;
    oldestWaitMinutes: number | null;
    retrying: number;
    givenUp: number;
    awaitingConsumer: number;
    /** The delivery lane's share of the above, by where each delivery goes (lib/outbox/jobs.ts). */
    destinations: Record<Destination, DeliveryBacklog>;
  };
  /**
   * PDF export (§10): renders waiting for the renderer, and those not made in the last 24 hours, by why
   * (the page's own: `deadline`, `out-of-memory`, `crashed`, `too-many-pages`, `too-large`; or the
   * install's: `unreachable`, `refused`, `gone`, `over-quota`). Their deliveries are also counted under
   * `outbox.destinations.render`.
   */
  renders: { queued: number; oldestQueuedMinutes: number | null; failed24h: number; failedByError: Partial<Record<RenderError, number>> };
  /**
   * The gate (§11.4): the states a source outside Library holds for a live step (Corsac's
   * signing, Fennec's deal document), and whether reconciliation keeps up with them. A gap is a state not
   * confirmed for two of the schedule's intervals (`LIBRARY_GATE_RECONCILE_MINUTES`), so two passes went by
   * without its source answering; `failing` counts those whose last reconciliation got no answer.
   */
  gate: { states: number; gaps: number; oldestGapMinutes: number | null; failing: number; gapsByKind: Record<string, number> };
  /**
   * Notices (§9): entries written in the last 24 hours (to an inbox, or kept for a
   * digest; a watched page's entry rewritten counts once), mails sent at once in the same 24 hours, each by
   * topic; and digests waiting to go, sent in the last 24 hours, and given up on (also counted under
   * `outbox.destinations.email`, where a dead one is the `outbox-failed` alert).
   */
  notices: { told24h: Partial<Record<Topic, number>>; mailed24h: Partial<Record<Topic, number>>; digests: { waiting: number; sent24h: number; failed: number } };
  /** Phase 4's counters (./counters.ts): Ask, the suite graph's calls and room references, in this process since it started. */
  counters: Record<Counter, number>;
}

type Row = Record<string, string | number | null>;
const num = (v: string | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Math.max(0, Number(v)));
const rows = async (db: DbOrTx, query: ReturnType<typeof sql>) => (await db.execute(query)) as unknown as Row[];

export async function readOpsMetrics(db: DbOrTx, ack: OpsMetrics["ack"], gate: { reconcileEveryMs: number } = gateSettings()): Promise<OpsMetrics> {
  const [log] = await rows(
    db,
    sql`SELECT pg_total_relation_size('doc_updates') AS bytes,
               count(*) FILTER (WHERE last_seq - snapshot_seq > ${COMPACTION_POINT}) AS past,
               coalesce(max(last_seq - snapshot_seq), 0) AS largest
          FROM doc_state`,
  );
  const [clash] = await rows(
    db,
    sql`SELECT count(*) AS open, extract(epoch FROM now() - min(created_at)) / 3600 AS oldest FROM clashes WHERE status = 'open'`,
  );
  const jobs = await rows(
    db,
    sql`SELECT kind, status, count(*) AS n, extract(epoch FROM now() - min(created_at)) / 60 AS oldest
          FROM job_outbox WHERE status IN ('pending', 'failed', 'running', 'dead') GROUP BY kind, status`,
  );
  // Only the ones held for it: a picture or a film is not scanned and holds nothing (lib/files/types.ts).
  const notScanned = await rows(
    db,
    sql`SELECT ft.reason, count(*) AS n, count(*) FILTER (WHERE ft.extracted_at > now() - interval '24 hours') AS recent
          FROM file_texts ft JOIN versions v ON v.id = ft.version_id
         WHERE ft.status = 'not-scanned' AND v.credential_flagged GROUP BY ft.reason`,
  );
  const [flags] = await rows(
    db,
    sql`SELECT count(*) AS flagged, count(*) FILTER (WHERE v.created_at > now() - interval '24 hours') AS recent
          FROM versions v LEFT JOIN file_texts ft ON ft.version_id = v.id
         WHERE v.credential_flagged AND v.purged_at IS NULL AND (v.markdown IS NOT NULL OR ft.status = 'scanned')`,
  );

  // The two partial indexes of 0020: renders queued, and renders failed by when.
  const [queuedRenders] = await rows(db, sql`SELECT count(*) AS n, extract(epoch FROM now() - min(requested_at)) / 60 AS oldest FROM renders WHERE status = 'queued'`);
  const failedRenders = await rows(db, sql`SELECT error, count(*) AS n FROM renders WHERE status = 'failed' AND finished_at > now() - interval '24 hours' GROUP BY error`);
  const renders: OpsMetrics["renders"] = { queued: num(queuedRenders?.n), oldestQueuedMinutes: orNull(queuedRenders?.oldest), failed24h: 0, failedByError: {} };
  for (const r of failedRenders) {
    renders.failedByError[String(r.error) as RenderError] = num(r.n);
    renders.failed24h += num(r.n);
  }

  // The gate's sourced states (0025): a small table, one row per signing document or deal step.
  const gapMs = 2 * gate.reconcileEveryMs;
  const gateRows = await rows(
    db,
    sql`SELECT st.kind, count(*) AS n,
               count(*) FILTER (WHERE coalesce(s.confirmed_at, s.created_at) < now() - make_interval(secs => ${gapMs / 1000})) AS gaps,
               extract(epoch FROM now() - min(coalesce(s.confirmed_at, s.created_at)) FILTER (WHERE coalesce(s.confirmed_at, s.created_at) < now() - make_interval(secs => ${gapMs / 1000}))) / 60 AS oldest,
               count(*) FILTER (WHERE s.failures > 0) AS failing
          FROM gate_states s JOIN gate_steps st ON st.id = s.step_id
         WHERE st.removed_at IS NULL GROUP BY st.kind`,
  );
  const gateMetrics: OpsMetrics["gate"] = { states: 0, gaps: 0, oldestGapMinutes: null, failing: 0, gapsByKind: {} };
  for (const g of gateRows) {
    gateMetrics.states += num(g.n);
    gateMetrics.gaps += num(g.gaps);
    gateMetrics.failing += num(g.failing);
    if (num(g.gaps)) gateMetrics.gapsByKind[String(g.kind)] = num(g.gaps);
    const oldest = orNull(g.oldest);
    if (oldest !== null) gateMetrics.oldestGapMinutes = Math.max(gateMetrics.oldestGapMinutes ?? 0, oldest);
  }

  const extraction: OpsMetrics["extraction"] = { waiting: 0, oldestWaitMinutes: null, failed24h: 0, givenUp: 0, notScanned: {}, notScanned24h: 0 };
  const destinations = Object.fromEntries(DESTINATIONS.map((d) => [d, { waiting: 0, oldestWaitMinutes: null, retrying: 0, givenUp: 0 }])) as Record<Destination, DeliveryBacklog>;
  const outbox: OpsMetrics["outbox"] = { waiting: 0, oldestWaitMinutes: null, retrying: 0, givenUp: 0, awaitingConsumer: 0, destinations };
  const older = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  for (const j of jobs) {
    const kind = String(j.kind);
    const n = num(j.n);
    if ((AWAITING_CONSUMER as readonly string[]).includes(kind)) {
      outbox.awaitingConsumer += n;
      continue;
    }
    const into = kind === EXTRACT_JOB ? extraction : outbox;
    const destination = destinationOf(kind);
    const lane = destination ? destinations[destination] : null;
    if (j.status === "dead") {
      into.givenUp += n;
      if (lane) lane.givenUp += n;
      continue;
    }
    into.waiting += n;
    into.oldestWaitMinutes = older(into.oldestWaitMinutes, orNull(j.oldest));
    if (into === outbox && j.status === "failed") outbox.retrying += n;
    if (lane) {
      lane.waiting += n;
      lane.oldestWaitMinutes = older(lane.oldestWaitMinutes, orNull(j.oldest));
      if (j.status === "failed") lane.retrying += n;
    }
  }
  // Notices (0033's index on created_at; job_outbox by kind and status).
  const told = await rows(db, sql`SELECT kind, count(*) AS n FROM notifications WHERE created_at > now() - interval '24 hours' GROUP BY kind`);
  const mailed = await rows(
    db,
    sql`SELECT CASE WHEN kind = 'library.deliver.email.room-alert' THEN 'room.alert' ELSE payload->>'kind' END AS kind, count(*) AS n
          FROM job_outbox WHERE kind IN ('library.deliver.email.notice', 'library.deliver.email.room-alert') AND status = 'done' AND done_at > now() - interval '24 hours' GROUP BY 1`,
  );
  const [sentDigests] = await rows(db, sql`SELECT count(*) AS n FROM digests WHERE sent_at > now() - interval '24 hours'`);
  const byTopic = (list: Row[]) => {
    const out: Partial<Record<Topic, number>> = {};
    for (const r of list) {
      const topic = topicOf(String(r.kind));
      if (topic) out[topic] = (out[topic] ?? 0) + num(r.n);
    }
    return out;
  };
  const digestJobs = jobs.filter((j) => j.kind === DIGEST_KIND);
  const notices: OpsMetrics["notices"] = {
    told24h: byTopic(told),
    mailed24h: byTopic(mailed),
    digests: {
      waiting: digestJobs.filter((j) => j.status !== "dead").reduce((n, j) => n + num(j.n), 0),
      sent24h: num(sentDigests?.n),
      failed: digestJobs.filter((j) => j.status === "dead").reduce((n, j) => n + num(j.n), 0),
    },
  };

  for (const r of notScanned) {
    const reason = String(r.reason) as NotScannedReason;
    extraction.notScanned[reason] = num(r.n);
    extraction.notScanned24h += num(r.recent);
    if (reason === "failed") extraction.failed24h = num(r.recent);
  }

  return {
    ack,
    updateLog: { bytes: num(log?.bytes), pagesPastCompaction: num(log?.past), largestUncompacted: num(log?.largest) },
    clashes: { open: num(clash?.open), oldestHours: orNull(clash?.oldest) },
    extraction,
    credentials: { flagged: num(flags?.flagged), flagged24h: num(flags?.recent) },
    outbox,
    renders,
    gate: gateMetrics,
    notices,
    counters: readCounters(),
  };
}

/** The collab service's acknowledgement numbers from its `/metrics` (collab/service.ts), or null when no URL is set. */
export async function fetchCollabAck(url: string | undefined, fetchImpl: typeof fetch = fetch): Promise<OpsMetrics["ack"]> {
  if (!url) return null;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(3_000), cache: "no-store" });
    if (!res.ok) return "unreachable";
    const ack = ((await res.json()) as { ack?: Partial<AckMetrics> }).ack;
    if (!ack || ![ack.count, ack.p50, ack.p95, ack.p99, ack.max].every((v) => typeof v === "number")) return "unreachable";
    return ack as AckMetrics;
  } catch {
    return "unreachable";
  }
}
