import { createHash, randomBytes } from "node:crypto";
import { asc, isNull, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { channelRules, channels } from "@/lib/db/schema";
import type { ChannelCondition, ChannelField, ChannelOp } from "@/lib/db/schema/revenue";
import { enqueueJob } from "@/lib/jobs/service";
import { CHANNELS_REFUSE } from "./words";

/**
 * A visit's channel is worked out when results are read, so a change of rules moves every figure and nothing is
 * rewritten. The classifier and its SQL `CASE` (`channelCase`) must give the same answer.
 */

export interface ChannelRow {
  id: string;
  name: string;
  position: number;
  fixed: "email" | "direct" | "other" | null;
}
export interface RuleRow {
  id: string;
  position: number;
  channelId: string;
  conditions: ChannelCondition[];
}
export interface ChannelSet {
  channels: ChannelRow[];
  rules: RuleRow[];
}

/** What a channel is worked out from: each part lower case, `''` for none. */
export interface Classed {
  source: string;
  medium: string;
  campaign: string;
  referrer: string;
  click: string;
  /** A touch's own kind, for the fixed rules (an email click, a referral sign-up); a counted visit has none. */
  kind?: "email_click" | "referral" | null;
}

/** The channels and rules a fresh install has: migration 0260 seeds the same, so the two must match. */
export const DEFAULT_CHANNELS: readonly ChannelRow[] = [
  { id: "chn_email", name: "Email", position: 1, fixed: "email" },
  { id: "chn_social", name: "Social", position: 2, fixed: null },
  { id: "chn_search", name: "Search", position: 3, fixed: null },
  { id: "chn_paid_search", name: "Paid search", position: 4, fixed: null },
  { id: "chn_paid_social", name: "Paid social", position: 5, fixed: null },
  { id: "chn_referral", name: "Referral", position: 6, fixed: null },
  { id: "chn_direct", name: "Direct", position: 7, fixed: "direct" },
  { id: "chn_other", name: "Other", position: 8, fixed: "other" },
];
export const DEFAULT_RULES: readonly RuleRow[] = [
  { id: "chr_paid_search_click", position: 1, channelId: "chn_paid_search", conditions: [{"field":"click","op":"is","values":["gclid","gbraid","wbraid","dclid","msclkid"]}] },
  { id: "chr_paid_search_cpc", position: 2, channelId: "chn_paid_search", conditions: [{"field":"medium","op":"is","values":["cpc","ppc"]},{"field":"source","op":"contains","values":["google","bing","duckduckgo","yahoo","ecosia","brave","baidu","yandex"]}] },
  { id: "chr_paid_search_paid", position: 3, channelId: "chn_paid_search", conditions: [{"field":"medium","op":"starts","values":["paid"]},{"field":"source","op":"contains","values":["google","bing","duckduckgo","yahoo","ecosia","brave","baidu","yandex"]}] },
  { id: "chr_paid_social_click", position: 4, channelId: "chn_paid_social", conditions: [{"field":"click","op":"is","values":["li_fat_id","ttclid"]}] },
  { id: "chr_paid_social_cpc", position: 5, channelId: "chn_paid_social", conditions: [{"field":"medium","op":"is","values":["cpc","ppc"]},{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","tiktok","mastodon","threads"]}] },
  { id: "chr_paid_social_paid", position: 6, channelId: "chn_paid_social", conditions: [{"field":"medium","op":"starts","values":["paid"]},{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","tiktok","mastodon","threads"]}] },
  { id: "chr_email_medium", position: 7, channelId: "chn_email", conditions: [{"field":"medium","op":"is","values":["email","newsletter"]}] },
  { id: "chr_social_medium", position: 8, channelId: "chn_social", conditions: [{"field":"medium","op":"is","values":["social"]}] },
  { id: "chr_social_source", position: 9, channelId: "chn_social", conditions: [{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","mastodon","threads"]}] },
  { id: "chr_social_source_short", position: 10, channelId: "chn_social", conditions: [{"field":"source","op":"is","values":["fb","ig","x","x.com","t.co","twitter","lnkd.in"]}] },
  { id: "chr_social_click", position: 11, channelId: "chn_social", conditions: [{"field":"click","op":"is","values":["fbclid"]}] },
  { id: "chr_social_referrer", position: 12, channelId: "chn_social", conditions: [{"field":"referrer","op":"ends","values":["linkedin.com","lnkd.in","facebook.com","fb.com","instagram.com","bsky.app","x.com","t.co","twitter.com","youtube.com","reddit.com","threads.net"]}] },
  { id: "chr_search_medium", position: 13, channelId: "chn_search", conditions: [{"field":"medium","op":"is","values":["organic"]}] },
  { id: "chr_search_referrer", position: 14, channelId: "chn_search", conditions: [{"field":"referrer","op":"contains","values":["google.","bing.","duckduckgo","yahoo.","ecosia","search.brave","baidu","yandex"]}] },
  { id: "chr_referral_medium", position: 15, channelId: "chn_referral", conditions: [{"field":"medium","op":"is","values":["referral"]}] },
  { id: "chr_referral_referrer", position: 16, channelId: "chn_referral", conditions: [{"field":"referrer","op":"any","values":[]}] },
];

/**
 * A table emptied of its channels gets the fresh install's back first, channels and rules in one transaction, so a
 * reader at the same moment never sees the channels without their rules.
 */
export async function loadChannels(dbx: DbOrTx): Promise<ChannelSet> {
  const [any] = await dbx.select({ id: channels.id }).from(channels).limit(1);
  if (!any) {
    await dbx.transaction(async (tx) => {
      await tx.insert(channels).values(DEFAULT_CHANNELS.map((c) => ({ ...c }))).onConflictDoNothing();
      await tx.insert(channelRules).values(DEFAULT_RULES.map((r) => ({ ...r, conditions: [...r.conditions] }))).onConflictDoNothing();
    });
  }
  const [cs, rs] = await Promise.all([
    dbx.select({ id: channels.id, name: channels.name, position: channels.position, fixed: channels.fixed }).from(channels).where(isNull(channels.archivedAt)).orderBy(asc(channels.position)),
    dbx.select({ id: channelRules.id, position: channelRules.position, channelId: channelRules.channelId, conditions: channelRules.conditions }).from(channelRules).orderBy(asc(channelRules.position)),
  ]);
  return { channels: cs, rules: rs };
}

const value = (c: Classed, field: ChannelField): string => (field === "referrer" ? c.referrer : field === "click" ? c.click : c[field]).toLowerCase();

export function conditionHolds(cond: ChannelCondition, c: Classed): boolean {
  const v = value(c, cond.field);
  if (cond.op === "any") return v !== "";
  if (!v) return false;
  return cond.values.some((raw) => {
    const x = raw.toLowerCase();
    return cond.op === "is" ? v === x : cond.op === "contains" ? v.includes(x) : cond.op === "starts" ? v.startsWith(x) : v.endsWith(x);
  });
}

/** The channel a visit or touch is in: the fixed rules, then the first rule whose every condition holds, then Direct or Other. */
export function classify(set: ChannelSet, c: Classed): ChannelRow {
  const fixed = (f: "email" | "direct" | "other") => set.channels.find((ch) => ch.fixed === f)!;
  const byId = new Map(set.channels.map((ch) => [ch.id, ch]));
  if (c.kind === "email_click") return fixed("email");
  if (c.kind === "referral") {
    const referral = set.channels.find((ch) => ch.name.toLowerCase() === "referral");
    if (referral) return referral;
  }
  for (const rule of set.rules) {
    const ch = byId.get(rule.channelId);
    if (ch && rule.conditions.every((cond) => conditionHolds(cond, c))) return ch;
  }
  if (!c.source && !c.medium && !c.campaign && !c.referrer && !c.click) return fixed("direct");
  return fixed("other");
}

export interface ChannelColumns {
  source: SQL;
  medium: SQL;
  campaign: SQL;
  referrer: SQL;
  click: SQL;
  kind?: SQL;
}

export const touchColumns = (alias: string): ChannelColumns => ({
  source: sql.raw(`${alias}.source`),
  medium: sql.raw(`${alias}.medium`),
  campaign: sql.raw(`${alias}.campaign`),
  referrer: sql.raw(`${alias}.referrer_host`),
  click: sql.raw(`${alias}.click_kind`),
  kind: sql.raw(`${alias}.kind`),
});

const lowered = (col: SQL): SQL => sql`lower(coalesce(${col}, ''))`;
const text = (v: string): SQL => sql`${v.toLowerCase()}::text`;

function conditionSql(cond: ChannelCondition, cols: ChannelColumns): SQL {
  const v = lowered(cols[cond.field]);
  if (cond.op === "any") return sql`(${v} <> '')`;
  if (!cond.values.length) return sql`false`;
  const each = cond.values.map((raw) =>
    cond.op === "is" ? sql`${v} = ${text(raw)}` : cond.op === "contains" ? sql`strpos(${v}, ${text(raw)}) > 0` : cond.op === "starts" ? sql`starts_with(${v}, ${text(raw)})` : sql`right(${v}, char_length(${text(raw)})) = ${text(raw)}`,
  );
  return sql`(${v} <> '' AND (${sql.join(each, sql` OR `)}))`;
}

/** The channel id of a touch, as `classify` would answer it. */
export function channelCase(set: ChannelSet, cols: ChannelColumns): SQL {
  const fixed = (f: "email" | "direct" | "other") => set.channels.find((ch) => ch.fixed === f)!.id;
  const live = new Set(set.channels.map((ch) => ch.id));
  const whens: SQL[] = [];
  if (cols.kind) {
    whens.push(sql`WHEN ${cols.kind} = 'email_click' THEN ${fixed("email")}::text`);
    const referral = set.channels.find((ch) => ch.name.toLowerCase() === "referral");
    if (referral) whens.push(sql`WHEN ${cols.kind} = 'referral' THEN ${referral.id}::text`);
  }
  for (const rule of set.rules) {
    if (!live.has(rule.channelId)) continue;
    whens.push(sql`WHEN ${sql.join(rule.conditions.map((c) => conditionSql(c, cols)), sql` AND `)} THEN ${rule.channelId}::text`);
  }
  const none = (["source", "medium", "campaign", "referrer", "click"] as const).map((f) => sql`${lowered(cols[f])} = ''`);
  whens.push(sql`WHEN ${sql.join(none, sql` AND `)} THEN ${fixed("direct")}::text`);
  return sql`(CASE ${sql.join(whens, sql` `)} ELSE ${fixed("other")}::text END)`;
}

export const CHANNEL_FIELDS: readonly ChannelField[] = ["source", "medium", "campaign", "referrer", "click"];
export const CHANNEL_OPS: readonly ChannelOp[] = ["is", "contains", "starts", "ends", "any"];
export const CHANNEL_LIMITS = { channels: 30, name: 40, rules: 100, conditions: 5, values: 50, value: 100 } as const;

/** What `get` handed out, so two people changing the rules cannot overwrite each other. */
export function channelsFingerprint(set: ChannelSet): string {
  const body = JSON.stringify([set.channels.map((c) => [c.id, c.name]), set.rules.map((r) => [r.channelId, r.conditions])]);
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

export interface ChannelsInput {
  channels: Array<{ id?: string; name: string }>;
  rules: Array<{ channel: string; conditions: ChannelCondition[] }>;
}

export function readChannelsInput(current: ChannelSet, input: ChannelsInput): ChannelSet | Refused {
  if (!Array.isArray(input.channels) || !Array.isArray(input.rules)) return { error: CHANNELS_REFUSE.shape };
  if (input.channels.length > CHANNEL_LIMITS.channels) return { error: CHANNELS_REFUSE.tooMany };
  const known = new Map(current.channels.map((c) => [c.id, c]));
  const names = new Set<string>();
  const out: ChannelRow[] = [];
  for (const [i, c] of input.channels.entries()) {
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (!name || name.length > CHANNEL_LIMITS.name) return { error: CHANNELS_REFUSE.name };
    if (names.has(name.toLowerCase())) return { error: CHANNELS_REFUSE.twice(name) };
    names.add(name.toLowerCase());
    const was = c.id ? known.get(c.id) : undefined;
    if (c.id && !was) return { error: CHANNELS_REFUSE.unknown(c.id) };
    out.push({ id: was?.id ?? `chn_${randomBytes(8).toString("hex")}`, name, position: i + 1, fixed: was?.fixed ?? null });
  }
  for (const f of ["email", "direct", "other"] as const) {
    if (!out.some((c) => c.fixed === f)) return { error: CHANNELS_REFUSE.fixed(current.channels.find((c) => c.fixed === f)?.name ?? f) };
  }
  if (input.rules.length > CHANNEL_LIMITS.rules) return { error: CHANNELS_REFUSE.tooManyRules };
  const byKey = new Map<string, ChannelRow>();
  for (const c of out) {
    byKey.set(c.id, c);
    byKey.set(c.name.toLowerCase(), c);
  }
  const rules: RuleRow[] = [];
  for (const [i, r] of input.rules.entries()) {
    const ch = typeof r?.channel === "string" ? (byKey.get(r.channel) ?? byKey.get(r.channel.trim().toLowerCase())) : undefined;
    if (!ch) return { error: CHANNELS_REFUSE.ruleChannel(i + 1) };
    if (!Array.isArray(r.conditions) || r.conditions.length < 1 || r.conditions.length > CHANNEL_LIMITS.conditions) return { error: CHANNELS_REFUSE.conditions(i + 1) };
    const conditions: ChannelCondition[] = [];
    for (const cond of r.conditions) {
      if (!CHANNEL_FIELDS.includes(cond?.field) || !CHANNEL_OPS.includes(cond?.op)) return { error: CHANNELS_REFUSE.condition(i + 1) };
      const values = cond.op === "any" ? [] : Array.isArray(cond.values) ? cond.values.map((v) => (typeof v === "string" ? v.trim().toLowerCase() : "")) : [];
      if (cond.op !== "any" && (!values.length || values.length > CHANNEL_LIMITS.values || values.some((v) => !v || v.length > CHANNEL_LIMITS.value))) return { error: CHANNELS_REFUSE.values(i + 1) };
      conditions.push({ field: cond.field, op: cond.op, values });
    }
    rules.push({ id: `chr_${randomBytes(8).toString("hex")}`, position: i + 1, channelId: ch.id, conditions });
  }
  return { channels: out, rules };
}

/** Replace the channels and their rules (managers): a channel left out is archived, so the costs on it keep it. */
export async function setChannels(db: Db, by: User, input: ChannelsInput & { fingerprint: string }): Promise<Refused | { set: true; fingerprint: string }> {
  if (!canManage(by)) return { error: CHANNELS_REFUSE.manage };
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.channels'))`);
    const current = await loadChannels(tx);
    if (input.fingerprint !== channelsFingerprint(current)) return { error: CHANNELS_REFUSE.stale };
    const next = readChannelsInput(current, input);
    if ("error" in next) return next;
    await tx.delete(channelRules);
    // Every live channel steps aside first (the fixed three, which never archive, under a passing name), so names can
    // swap and the order change in any way; the ones sent come back, the rest stay archived.
    await tx.execute(sql`UPDATE channels SET archived_at = now() WHERE archived_at IS NULL AND fixed IS NULL`);
    await tx.execute(sql`UPDATE channels SET name = left('~' || id, 40) WHERE fixed IS NOT NULL`);
    for (const c of next.channels) {
      await tx.insert(channels).values({ id: c.id, name: c.name, position: c.position, fixed: c.fixed }).onConflictDoUpdate({ target: channels.id, set: { name: c.name, position: c.position, archivedAt: null } });
    }
    if (next.rules.length) await tx.insert(channelRules).values(next.rules.map((r) => ({ id: r.id, position: r.position, channelId: r.channelId, conditions: r.conditions })));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "channels.changed", targetType: "settings", meta: { channels: next.channels.length, rules: next.rules.length } });
    await enqueueJob(tx, "paid.spend_costs", {}, { idempotencyKey: `paid.spend_costs:channels:${randomBytes(8).toString("hex")}` });
    return { set: true as const, fingerprint: channelsFingerprint(next) };
  });
}

export interface ChannelMove {
  from: string;
  to: string;
  touches: number;
}

export async function previewChannels(dbx: DbOrTx, input: ChannelsInput): Promise<Refused | { channels: Array<{ id: string; name: string; now: number; then: number }>; moves: ChannelMove[]; touches: number }> {
  const current = await loadChannels(dbx);
  const next = readChannelsInput(current, input);
  if ("error" in next) return next;
  const rows = await dbx.execute<{ was: string; will: string; n: number }>(sql`
    SELECT ${channelCase(current, touchColumns("t"))} AS was, ${channelCase(next, touchColumns("t"))} AS will, count(*)::int AS n
    FROM touches t WHERE t.at >= now() - interval '90 days' GROUP BY 1, 2`);
  const names = new Map([...current.channels, ...next.channels].map((c) => [c.id, c.name]));
  const all = new Map<string, { id: string; name: string; now: number; then: number }>();
  for (const c of next.channels) all.set(c.id, { id: c.id, name: c.name, now: 0, then: 0 });
  let total = 0;
  for (const r of rows) {
    total += r.n;
    const was = all.get(r.was) ?? all.set(r.was, { id: r.was, name: names.get(r.was) ?? r.was, now: 0, then: 0 }).get(r.was)!;
    was.now += r.n;
    all.get(r.will)!.then += r.n;
  }
  const moves = rows.filter((r) => r.was !== r.will).map((r) => ({ from: names.get(r.was) ?? r.was, to: names.get(r.will) ?? r.will, touches: r.n })).sort((a, b) => b.touches - a.touches);
  return { channels: [...all.values()], moves, touches: total };
}
