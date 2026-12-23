import { sql, type SQL } from "drizzle-orm";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { escapeLike } from "@/lib/audience/email";
import { figure } from "@/lib/audience/words";
import type { DbOrTx } from "@/lib/db/client";
import type { RecipientState, SkipReason, Variant } from "@/lib/db/schema";
import { outcomeWhere, type RecipientOutcome } from "./results";
import { DAILY_LIMIT, domainWaitWords, messages } from "@/lib/mail/words";
import { clockTime, formatDate, formatDateTime } from "@codefox/shared/format";
import type { CampaignView } from "./campaigns";
import { countsOf, type Counts } from "./counts";
import { HEAD } from "@/lib/brand/head";
import { pauseSentence, people, progressLine } from "./words";
import { sendingLimits } from "./limits";

export interface RecipientRow {
  contactId: string;
  email: string;
  name: string | null;
  state: RecipientState;
  skipReason: SkipReason | null;
  suppression: string | null;
  failure: string | null;
  bounce: "hard" | "soft" | null;
  attempts: number;
  sentAt: Date | null;
  deliveredAt: Date | null;
  updatedAt: Date;
  opens: number;
  clicks: number;
  autoClicks: number;
  firstOpenedAt: Date | null;
  firstClickedAt: Date | null;
  unsubscribedAt: Date | null;
  variant: Variant | null;
  archived: boolean;
}

export const RECIPIENT_PAGE = 50;

export async function listRecipients(
  dbx: DbOrTx,
  campaignId: string,
  input: { states?: readonly RecipientState[]; reasons?: readonly SkipReason[]; outcome?: RecipientOutcome | null; q?: string; cursor?: string | null; before?: string | null; limit?: number } = {},
): Promise<{ rows: RecipientRow[]; next: string | null; prev: string | null; total: number }> {
  const limit = clampLimit(input.limit, { fallback: RECIPIENT_PAGE, max: 200 });
  const where: SQL[] = [sql`r.campaign_id = ${campaignId}`];
  if (input.states?.length) where.push(sql`r.state IN ${[...input.states]}`);
  if (input.reasons?.length) where.push(sql`r.skip_reason IN ${[...input.reasons]}`);
  // An outcome is a contact's: an erased contact, who is no contact any more, is not listed under one.
  if (input.outcome) where.push(sql`${outcomeWhere(input.outcome)} AND c.id IS NOT NULL`);
  const q = input.q?.trim().toLowerCase();
  if (q) where.push(sql`(lower(r.email) LIKE ${`%${escapeLike(q)}%`} OR lower(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) LIKE ${`%${escapeLike(q)}%`})`);
  const filter = sql.join(where, sql` AND `);
  const back = input.before ?? null;
  const after = back ? null : (input.cursor ?? null);
  const rows = (await dbx.execute(sql`
    SELECT r.contact_id, r.email, nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name, r.state, r.skip_reason, r.suppression, r.failure,
           r.bounce, r.attempts, r.sent_at, r.delivered_at, r.updated_at, r.opens, r.clicks, r.auto_clicks, r.first_opened_at, r.first_clicked_at,
           r.unsubscribed_at, r.variant, c.archived_at IS NOT NULL AS archived
    FROM campaign_recipients r LEFT JOIN contacts c ON c.id = r.contact_id
    WHERE ${filter}${after ? sql` AND r.contact_id > ${after}` : sql``}${back ? sql` AND r.contact_id < ${back}` : sql``}
    ORDER BY r.contact_id ${back ? sql`DESC` : sql`ASC`}
    LIMIT ${limit + 1}`)) as unknown as Array<Record<string, unknown>>;
  const [counted] = (await dbx.execute(sql`
    SELECT count(*)::int AS n FROM campaign_recipients r LEFT JOIN contacts c ON c.id = r.contact_id WHERE ${filter}`)) as unknown as Array<{ n: number }>;
  const more = rows.length > limit;
  const read = rows.slice(0, limit);
  const page = (back ? read.reverse() : read).map(
    (r): RecipientRow => ({
      contactId: String(r.contact_id),
      email: String(r.email),
      name: (r.name as string | null) ?? null,
      state: r.state as RecipientState,
      skipReason: (r.skip_reason as SkipReason | null) ?? null,
      suppression: (r.suppression as string | null) ?? null,
      failure: (r.failure as string | null) ?? null,
      bounce: (r.bounce as "hard" | "soft" | null) ?? null,
      attempts: Number(r.attempts),
      sentAt: r.sent_at ? new Date(String(r.sent_at)) : null,
      deliveredAt: r.delivered_at ? new Date(String(r.delivered_at)) : null,
      updatedAt: new Date(String(r.updated_at)),
      opens: Number(r.opens),
      clicks: Number(r.clicks),
      autoClicks: Number(r.auto_clicks),
      firstOpenedAt: r.first_opened_at ? new Date(String(r.first_opened_at)) : null,
      firstClickedAt: r.first_clicked_at ? new Date(String(r.first_clicked_at)) : null,
      unsubscribedAt: r.unsubscribed_at ? new Date(String(r.unsubscribed_at)) : null,
      variant: (r.variant as Variant | null) ?? null,
      archived: r.archived === true,
    }),
  );
  return {
    rows: page,
    next: back || more ? (page.at(-1)?.contactId ?? null) : null,
    prev: back ? (more ? (page[0]?.contactId ?? null) : null) : after ? (page[0]?.contactId ?? null) : null,
    total: counted?.n ?? 0,
  };
}

export interface Standing {
  counts: Counts;
  toSend: number;
  sent: number;
  progress: string;
  /** What it waits for, in a sentence, or null: the daily limit ("The rest go tomorrow at 00:00 UTC: ..."), its time. */
  waiting: string | null;
  waitingAt: { before: string; at: Date; after: string } | null;
  limitSettings: string | null;
  limitLabel: string | null;
  /** Why it paused, in a sentence, or null. */
  paused: string | null;
}

export async function standingOf(dbx: DbOrTx, c: CampaignView, counts: Counts = countsOf(c.counts), now: Date = new Date()): Promise<Standing> {
  const toSend = Math.max(0, counts.total - counts.skipped);
  const sent = counts.handed;
  let waiting: string | null = null;
  let waitingAt: Standing["waitingAt"] = null;
  let limitSettings: string | null = null;
  let limitLabel: string | null = null;
  let paused: string | null = null;
  if (c.state === "sending" && c.waitingUntil && c.waitingUntil.getTime() > now.getTime()) {
    // Read from the day it waits after: a domain whose slow start is used up that day says so, else the workspace's daily
    // limit. A cap at the workspace's limit is that limit binding, not the slow start (as `lib/mail/allowance.ts`
    // decides).
    const heldOn = new Date(c.waitingUntil.getTime() - 1).toISOString().slice(0, 10);
    const domainIds = [...new Set([c.frozen?.sender, ...(c.frozen?.versions ?? []).map((v) => v.sender)].filter((x) => x !== undefined).map((x) => x.domainId))];
    const [full] = domainIds.length
      ? ((await dbx.execute(sql`
          SELECT d.domain, x.cap FROM sending_domain_days x JOIN sending_domains d ON d.id = x.domain_id
          WHERE x.domain_id IN ${domainIds} AND x.day = ${heldOn}::date AND x.cap IS NOT NULL AND x.sent >= x.cap
            AND x.cap < coalesce((SELECT mail_daily_limit FROM instance_settings WHERE id = 'default'), ${DAILY_LIMIT.default})
          ORDER BY d.domain LIMIT 1`)) as unknown as Array<{ domain: string; cap: number }>)
      : [];
    let after: string;
    if (full) {
      after = domainWaitWords(full.domain, full.cap);
      limitSettings = "/settings/sending#domains";
      limitLabel = "See the slow start";
    } else {
      const [row] = (await dbx.execute(sql`SELECT mail_daily_limit AS l FROM instance_settings WHERE id = 'default'`)) as unknown as Array<{ l: number }>;
      after = `: today's limit of ${messages(row?.l ?? 2000)} is used up.`;
      limitSettings = "/settings/sending#daily-limit";
      limitLabel = "Change the daily limit";
    }
    waiting = `The rest go ${relativeDay(c.waitingUntil, now)} at ${clockTime(c.waitingUntil, { timeZone: "UTC", zone: true })}${after}`;
    waitingAt = { before: "The rest go ", at: c.waitingUntil, after };
  } else if (c.state === "sending" && !c.fanoutDone) {
    waiting = "Reading the audience: who gets it and who does not.";
  } else if (c.state === "sending" && c.frozen?.subjectTest && (c.testPhase === "testing" || c.testPhase === "waiting")) {
    const [g] = (await dbx.execute(sql`
      SELECT count(*) FILTER (WHERE in_test AND variant = 'a')::int AS a, count(*) FILTER (WHERE in_test AND variant = 'b')::int AS b,
             count(*) FILTER (WHERE NOT in_test AND state = 'queued')::int AS rest
      FROM campaign_recipients WHERE campaign_id = ${c.id}`)) as unknown as Array<{ a: number; b: number; rest: number }>;
    const rest = people(g?.rest ?? 0);
    if (c.testPhase === "testing") {
      waiting = `Testing two subjects: each goes first to its own test group (${figure(g?.a ?? 0)} and ${figure(g?.b ?? 0)} people). The other ${rest} wait for the better one.`;
    } else if (c.frozen.subjectTest.pick === "manual") {
      waiting = `Both subjects have reached their test groups. The other ${rest} wait for a person who can manage ${HEAD.name} to pick one.`;
    } else if (c.testDecideAt) {
      const after = `, the one more people clicked goes to the other ${rest} (subject A if neither is ahead).`;
      waiting = `Both subjects have reached their test groups. ${formatDateTime(c.testDecideAt, { timeZone: "UTC", zone: true })}${after}`;
      waitingAt = { before: "Both subjects have reached their test groups. On ", at: c.testDecideAt, after };
    }
  } else if (c.state === "scheduled" && c.scheduledAt) {
    waiting = `It goes ${formatDateTime(c.scheduledAt, { timeZone: "UTC", zone: true })}.`;
    waitingAt = { before: "It goes ", at: c.scheduledAt, after: "." };
  }
  if (c.state === "paused" && c.pauseReason) {
    const limits = await sendingLimits(dbx);
    paused = pauseSentence(c.pauseReason, { detail: c.pauseDetail, by: c.pausedByName, bounceBp: limits.bounceBp, complaintBp: limits.complaintBp });
  }
  return { counts, toSend, sent, progress: progressLine(sent, toSend), waiting, waitingAt, limitSettings, limitLabel, paused };
}

function relativeDay(at: Date, now: Date): string {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  if (day(at) === day(now)) return "today";
  if (day(at) === day(tomorrow)) return "tomorrow";
  return `on ${formatDate(at, { timeZone: "UTC" })}`;
}
