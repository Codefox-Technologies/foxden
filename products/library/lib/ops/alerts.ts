/**
 * The thresholds on what is measured (design §15.5), and the alert line each one raises when crossed.
 * `deploy/monitor.sh` reads the lines from `/api/ops/metrics?format=text` every minute and sends them
 * down the suite's alert path (`MONITOR_ALERT_CMD`), with the box's own checks.
 *
 * Every threshold is an operator setting in `.env` with the default below,
 * and every one is crossed by being ABOVE it: a threshold of 0 alerts on the first one. Two things are
 * measured without a setting: a backup that finds a file missing (`deploy/monitor.sh` reads the last
 * proof: one missing file is always an alert) and the backup's age (`MONITOR_BACKUP_MAX_AGE_HOURS`,
 * the shared monitor's own key).
 *
 * A line is `<key>: <message>`. The key stays the same while the numbers in the message move, which is
 * how the monitor tells a problem that persists from a new one.
 */
import { z } from "zod/v3";
import type { DeliveryBacklog, OpsMetrics } from "./metrics";

/** Spread into lib/config/env.ts's schema: blank or unset is the default. */
export const alertThresholdsShape = {
  /** §15.4: 95% of edits acknowledged under 150 ms. */
  LIBRARY_ALERT_ACK_P95_MS: z.coerce.number().positive().default(150),
  /** The update log on disk (`doc_updates`, with its index and the space compaction has not yet given back). */
  LIBRARY_ALERT_UPDATE_LOG_MB: z.coerce.number().int().nonnegative().default(1024),
  /** One page's updates not yet compacted: twice §15.4's compaction point, so compaction is not keeping up. */
  LIBRARY_ALERT_UNCOMPACTED: z.coerce.number().int().nonnegative().default(20_000),
  /** The oldest clash still open, in hours: someone's edit has waited that long to be resolved. */
  LIBRARY_ALERT_CLASH_HOURS: z.coerce.number().positive().default(72),
  /** The longest a file version has waited to be read, in minutes. */
  LIBRARY_ALERT_EXTRACT_WAIT_MINUTES: z.coerce.number().positive().default(30),
  /** Files the reader failed on in the last 24 hours, plus extraction jobs given up on. */
  LIBRARY_ALERT_EXTRACT_FAILURES: z.coerce.number().int().nonnegative().default(5),
  /** Files that could not be scanned in the last 24 hours (too large, no text layer, an unreadable type, failed). */
  LIBRARY_ALERT_NOT_SCANNED: z.coerce.number().int().nonnegative().default(50),
  /** Versions saved with a credential-shaped value in the last 24 hours (§16.4). */
  LIBRARY_ALERT_CREDENTIAL_FLAGS: z.coerce.number().int().nonnegative().default(0),
  /** The longest an outbox delivery has waited, in minutes. */
  LIBRARY_ALERT_OUTBOX_WAIT_MINUTES: z.coerce.number().positive().default(15),
  /** Outbox deliveries given up on after their last attempt, until someone retries them. */
  LIBRARY_ALERT_OUTBOX_FAILED: z.coerce.number().int().nonnegative().default(0),
  /** PDFs asked for and not made in the last 24 hours (§10), whatever the reason: a page the renderer refused, or a renderer that never answered. */
  LIBRARY_ALERT_RENDER_FAILURES: z.coerce.number().int().nonnegative().default(5),
  /** Gate states a source outside Library holds that went unconfirmed for two reconciliation intervals (§11.4): their gated items stay locked. */
  LIBRARY_ALERT_GATE_GAPS: z.coerce.number().int().nonnegative().default(0),
};

export type AlertThresholds = { [K in keyof typeof alertThresholdsShape]: number };

/** The defaults, as an operator who sets nothing gets them. */
export const DEFAULT_THRESHOLDS: AlertThresholds = z.object(alertThresholdsShape).parse({});

/** The thresholds out of a parsed environment. */
export function alertThresholds(e: AlertThresholds): AlertThresholds {
  return Object.fromEntries(Object.keys(alertThresholdsShape).map((k) => [k, e[k as keyof AlertThresholds]])) as AlertThresholds;
}

/** Fewer acknowledgements than this since the collab service started say nothing about its p95. */
export const MIN_ACK_SAMPLES = 20;

export interface OpsAlert {
  key: string;
  message: string;
}

const MB = 1024 * 1024;
const n = (v: number) => v.toLocaleString("en-GB");
const round = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);

/** Every threshold `m` crosses, in the order §15.5 lists them. */
export function opsAlerts(m: OpsMetrics, t: AlertThresholds): OpsAlert[] {
  const out: OpsAlert[] = [];
  const add = (key: string, message: string) => out.push({ key, message });

  if (m.ack === "unreachable") add("ack-unmeasured", "the collab service's /metrics did not answer, so edit acknowledgement is not measured");
  else if (m.ack && m.ack.count >= MIN_ACK_SAMPLES && m.ack.p95 > t.LIBRARY_ALERT_ACK_P95_MS)
    add("ack-latency", `edits are acknowledged in ${m.ack.p95} ms at p95 (p99 ${m.ack.p99} ms, slowest ${m.ack.max} ms), over ${t.LIBRARY_ALERT_ACK_P95_MS} ms`);

  if (m.updateLog.bytes > t.LIBRARY_ALERT_UPDATE_LOG_MB * MB)
    add("update-log-size", `the update log takes ${round(m.updateLog.bytes / MB)} MB on disk, over ${n(t.LIBRARY_ALERT_UPDATE_LOG_MB)} MB`);
  if (m.updateLog.largestUncompacted > t.LIBRARY_ALERT_UNCOMPACTED)
    add(
      "compaction-backlog",
      `a page has ${n(m.updateLog.largestUncompacted)} updates not yet compacted, over ${n(t.LIBRARY_ALERT_UNCOMPACTED)} (${n(m.updateLog.pagesPastCompaction)} page(s) past the compaction point): is the collab service compacting?`,
    );

  if (m.clashes.oldestHours !== null && m.clashes.oldestHours > t.LIBRARY_ALERT_CLASH_HOURS)
    add("clash-age", `${n(m.clashes.open)} clash(es) open, the oldest for ${round(m.clashes.oldestHours)} h, over ${t.LIBRARY_ALERT_CLASH_HOURS} h`);

  const x = m.extraction;
  if (x.oldestWaitMinutes !== null && x.oldestWaitMinutes > t.LIBRARY_ALERT_EXTRACT_WAIT_MINUTES)
    add("extraction-queue", `${n(x.waiting)} file(s) waiting to be read, the oldest for ${round(x.oldestWaitMinutes)} min, over ${t.LIBRARY_ALERT_EXTRACT_WAIT_MINUTES} min: is the extractor running?`);
  if (x.failed24h + x.givenUp > t.LIBRARY_ALERT_EXTRACT_FAILURES)
    add("extraction-failures", `the reader failed on ${n(x.failed24h)} file(s) in the last 24 h and ${n(x.givenUp)} extraction job(s) were given up on, over ${n(t.LIBRARY_ALERT_EXTRACT_FAILURES)}`);
  if (x.notScanned24h > t.LIBRARY_ALERT_NOT_SCANNED)
    add("not-scanned", `${n(x.notScanned24h)} file(s) could not be scanned in the last 24 h, over ${n(t.LIBRARY_ALERT_NOT_SCANNED)}; each stays flagged until a manager releases it`);

  if (m.credentials.flagged24h > t.LIBRARY_ALERT_CREDENTIAL_FLAGS)
    add("credential-flags", `${n(m.credentials.flagged24h)} version(s) saved with a credential-shaped value in the last 24 h, over ${n(t.LIBRARY_ALERT_CREDENTIAL_FLAGS)}: they cannot leave Vulpes until the value is removed or released`);

  const o = m.outbox;
  // Which destinations it is (§15.5: Fennec, Corsac, email, the renderer), where any is.
  const where = (count: (d: DeliveryBacklog) => number) => {
    const parts = Object.entries(o.destinations).filter(([, d]) => count(d) > 0).map(([name, d]) => `${name} ${n(count(d))}`);
    return parts.length ? ` (${parts.join(", ")})` : "";
  };
  if (o.oldestWaitMinutes !== null && o.oldestWaitMinutes > t.LIBRARY_ALERT_OUTBOX_WAIT_MINUTES)
    add("outbox-backlog", `${n(o.waiting)} outbox deliver${o.waiting === 1 ? "y" : "ies"}${where((d) => d.waiting)} waiting, the oldest for ${round(o.oldestWaitMinutes)} min, over ${t.LIBRARY_ALERT_OUTBOX_WAIT_MINUTES} min`);
  if (o.givenUp > t.LIBRARY_ALERT_OUTBOX_FAILED)
    add("outbox-failed", `${n(o.givenUp)} outbox deliver${o.givenUp === 1 ? "y" : "ies"}${where((d) => d.givenUp)} ${o.givenUp === 1 ? "was" : "were"} given up on after the last attempt, over ${n(t.LIBRARY_ALERT_OUTBOX_FAILED)}`);

  const r = m.renders;
  if (r.failed24h > t.LIBRARY_ALERT_RENDER_FAILURES) {
    const why = Object.entries(r.failedByError).map(([error, count]) => `${error} ${n(count)}`).join(", ");
    add("render-failures", `${n(r.failed24h)} PDF(s) asked for were not made in the last 24 h (${why}), over ${n(t.LIBRARY_ALERT_RENDER_FAILURES)}: is the renderer up, and are its limits right for what people print?`);
  }

  const g = m.gate;
  if (g.gaps > t.LIBRARY_ALERT_GATE_GAPS) {
    const kinds = Object.entries(g.gapsByKind).map(([kind, count]) => `${kind} ${n(count)}`).join(", ");
    add(
      "gate-gaps",
      `${n(g.gaps)} gate step state(s) went unconfirmed by their source for two reconciliation intervals (${kinds}; the oldest for ${round(g.oldestGapMinutes ?? 0)} min, ${n(g.failing)} failing), over ${n(t.LIBRARY_ALERT_GATE_GAPS)}: their gated items stay locked until the source answers`,
    );
  }

  return out;
}

/** The text the monitor reads: one `<key>: <message>` line per alert, nothing when all is well. */
export function alertText(alerts: OpsAlert[]): string {
  return alerts.map((a) => `${a.key}: ${a.message}\n`).join("");
}
