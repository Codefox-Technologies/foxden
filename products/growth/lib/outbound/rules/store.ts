import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { outreachRules, outreachRuleVersions, type OutreachRuleVia, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Via } from "@/lib/outward/hold";
import { ruleRegionFor } from "../regions";
import { RULES_COPY } from "../words";
import { classifyChange, type Direction } from "./classify-change";
import { isPresetRegion, presetRule } from "./presets";
import { RULE_REGION, regionRuleSchema, type RegionRule } from "./schema";

/**
 * A rule applies from the moment it is saved; who checked one changes nothing about sending. Allowing less is any
 * tool's; allowing more, and turning a rule off, are a manager's on the rule's page. Every version is kept: the
 * runtime login may only add one, and set `ended_at`.
 */

export interface RuleInForce {
  /** The person's country, `EU`, or `*`. */
  region: string;
  versionId: string;
  version: number;
  rule: RegionRule;
}

/** `*` among them. */
export async function rulesInForce(dbx: DbOrTx): Promise<Map<string, RuleInForce>> {
  const rows = await dbx
    .select({ region: outreachRules.region, version: outreachRules.currentVersion, versionId: outreachRuleVersions.id, rule: outreachRuleVersions.rule })
    .from(outreachRules)
    .innerJoin(outreachRuleVersions, and(eq(outreachRuleVersions.region, outreachRules.region), eq(outreachRuleVersions.version, outreachRules.currentVersion)));
  return new Map(rows.map((r) => [r.region, { region: r.region, versionId: r.versionId, version: r.version, rule: r.rule }]));
}

export function pickRule(rules: ReadonlyMap<string, RuleInForce>, region: string | null | undefined): RuleInForce {
  const at = rules.get(ruleRegionFor(region, new Set(rules.keys())));
  if (!at) throw new Error("The default outreach rule is missing: migration 0321 makes it.");
  return at;
}

export async function ruleFor(dbx: DbOrTx, region: string | null | undefined): Promise<RuleInForce> {
  return pickRule(await rulesInForce(dbx), region);
}

export interface RuleRow {
  region: string;
  version: number;
  versionId: string;
  rule: RegionRule;
  preset: string | null;
  switchedOnBy: string | null;
  switchedOnAt: Date | null;
  changedBy: string | null;
  changedVia: OutreachRuleVia;
  changedAt: Date;
  checkedBy: string | null;
  checkedAt: Date | null;
  checkedNote: string | null;
  libraryFileId: string | null;
}

const switchedBy = sql<string | null>`(SELECT name FROM users WHERE users.id = ${outreachRules.switchedOnBy})`;
const checkedByName = sql<string | null>`(SELECT name FROM users WHERE users.id = ${outreachRules.checkedBy})`;

export async function listRules(dbx: DbOrTx): Promise<RuleRow[]> {
  const rows = await dbx
    .select({
      region: outreachRules.region,
      version: outreachRules.currentVersion,
      versionId: outreachRuleVersions.id,
      rule: outreachRuleVersions.rule,
      preset: outreachRules.preset,
      switchedOnBy: switchedBy,
      switchedOnAt: outreachRules.switchedOnAt,
      changedBy: users.name,
      changedVia: outreachRuleVersions.changedVia,
      changedAt: outreachRuleVersions.changedAt,
      checkedBy: checkedByName,
      checkedAt: outreachRules.checkedAt,
      checkedNote: outreachRules.checkedNote,
      libraryFileId: outreachRules.libraryFileId,
    })
    .from(outreachRules)
    .innerJoin(outreachRuleVersions, and(eq(outreachRuleVersions.region, outreachRules.region), eq(outreachRuleVersions.version, outreachRules.currentVersion)))
    .leftJoin(users, eq(users.id, outreachRuleVersions.changedBy))
    .orderBy(sql`${outreachRules.region} = '*' DESC`, asc(outreachRules.region));
  return rows;
}

/** Null when the region follows another. */
export async function getRule(dbx: DbOrTx, region: string): Promise<RuleRow | null> {
  return (await listRules(dbx)).find((r) => r.region === region) ?? null;
}

export interface RuleVersionRow {
  id: string;
  version: number;
  rule: RegionRule;
  changedBy: string | null;
  changedVia: OutreachRuleVia;
  changedAt: Date;
  note: string | null;
  endedAt: Date | null;
}

/** Those of a rule turned off among them. */
export async function ruleVersions(dbx: DbOrTx, region: string): Promise<RuleVersionRow[]> {
  return dbx
    .select({
      id: outreachRuleVersions.id,
      version: outreachRuleVersions.version,
      rule: outreachRuleVersions.rule,
      changedBy: users.name,
      changedVia: outreachRuleVersions.changedVia,
      changedAt: outreachRuleVersions.changedAt,
      note: outreachRuleVersions.note,
      endedAt: outreachRuleVersions.endedAt,
    })
    .from(outreachRuleVersions)
    .leftJoin(users, eq(users.id, outreachRuleVersions.changedBy))
    .where(eq(outreachRuleVersions.region, region))
    .orderBy(desc(outreachRuleVersions.version));
}

const viaOf = (via: Via): OutreachRuleVia => (via === "tool" ? "tool" : "screen");
const NOTE_MAX = 500;

/** Each parsed by the schema, so a stored jsonb's key order decides nothing. */
const sameRule = (a: RegionRule, b: RegionRule): boolean => JSON.stringify(regionRuleSchema.parse(a)) === JSON.stringify(regionRuleSchema.parse(b));

/** Turned on again after it was off, it goes on from its last. */
async function nextVersion(tx: Tx, region: string): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`coalesce(max(${outreachRuleVersions.version}), 0)::int` }).from(outreachRuleVersions).where(eq(outreachRuleVersions.region, region));
  return (row?.n ?? 0) + 1;
}

export function ruleProblem(rule: RegionRule): string | null {
  const e = rule.electronic;
  const asks = [e.cold_named, e.cold_role, e.cold_individual].includes("ask_once");
  if (asks && !rule.must_carry.consent_ask) return RULES_COPY.askNeedsWords;
  return null;
}

const refusedOf = (error: string): Refused => ({ error });

/**
 * Any tool may, unless the company made the rule that applies now stricter than the preset: then it would allow more,
 * and is a manager's on the screen.
 */
export async function applyPreset(db: Db, by: User, region: string, via: Via): Promise<Refused | { region: string; version: number; versionId: string; direction: Direction | "same" }> {
  return db.transaction((tx) => switchOnPresetIn(tx, by, region, via));
}

/** In the caller's transaction, so the rules page and Compliance agree. */
export async function switchOnPresetIn(tx: Tx, by: User, region: string, via: Via): Promise<Refused | { region: string; version: number; versionId: string; direction: Direction | "same" }> {
  if (!canManage(by)) return refusedOf(RULES_COPY.manage);
  if (!isPresetRegion(region)) return refusedOf(RULES_COPY.noPreset);
  const rule = presetRule(region, await companyName(tx));
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('outreach_rule:' || ${region}))`);
  const [have] = await tx.select({ region: outreachRules.region }).from(outreachRules).where(eq(outreachRules.region, region)).limit(1);
  if (have) return refusedOf(RULES_COPY.alreadyOn(region));
  const now = await ruleFor(tx, region);
  const change = classifyChange(now.rule, rule);
  if (change.direction === "looser" && via === "tool") return refusedOf(RULES_COPY.looserPreset(region));
  const version = await nextVersion(tx, region);
  const id = newId("rgr");
  await tx.insert(outreachRuleVersions).values({ id, region, version, rule, changedBy: by.id, changedVia: viaOf(via) });
  await tx.insert(outreachRules).values({ region, currentVersion: version, preset: region, switchedOnBy: by.id, switchedOnAt: new Date() });
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.rule_switched_on", targetType: "outreach_rule", targetId: region, meta: { region, version, preset: region } });
  return { region, version, versionId: id, direction: change.direction };
}

/**
 * A change that allows more, in any part, is refused through a tool. Running people follow the new rule at their next
 * electronic step.
 */
export async function changeRule(
  db: Db,
  by: User,
  region: string,
  raw: unknown,
  via: Via,
  note?: string | null,
): Promise<Refused | { changed: boolean; version: number; versionId: string; direction: Direction | "same"; parts: Array<{ part: string; direction: Direction }> }> {
  if (!canManage(by)) return refusedOf(RULES_COPY.manage);
  if (!RULE_REGION.test(region)) return refusedOf(RULES_COPY.badRegion);
  const parsed = regionRuleSchema.safeParse(raw);
  if (!parsed.success) return refusedOf(RULES_COPY.badRule(parsed.error.issues[0]?.path.join(".") ?? "rule", parsed.error.issues[0]?.message ?? ""));
  const rule = parsed.data;
  if (rule.region !== region) return refusedOf(RULES_COPY.otherRegion);
  const problem = ruleProblem(rule);
  if (problem) return refusedOf(problem);
  const said = note?.trim() || null;
  if (said && said.length > NOTE_MAX) return refusedOf(RULES_COPY.noteTooLong);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('outreach_rule:' || ${region}))`);
    const was = await getRule(tx, region);
    if (!was) return refusedOf(RULES_COPY.notOn(region));
    const change = classifyChange(was.rule, rule);
    if (change.direction === "looser" && via === "tool") return refusedOf(RULES_COPY.looserByTool);
    // A change of words alone is still a version. The stored jsonb may order its keys differently, so both sides go
    // through the schema.
    if (sameRule(was.rule, rule)) return { changed: false, version: was.version, versionId: was.versionId, direction: "same" as const, parts: [] };
    const version = await nextVersion(tx, region);
    const id = newId("rgr");
    await tx.insert(outreachRuleVersions).values({ id, region, version, rule, changedBy: by.id, changedVia: viaOf(via), note: said });
    await tx.update(outreachRules).set({ currentVersion: version }).where(eq(outreachRules.region, region));
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: "outreach.rule_changed",
      targetType: "outreach_rule",
      targetId: region,
      meta: { region, version, direction: change.direction },
    });
    return { changed: true, version, versionId: id, direction: change.direction, parts: change.parts };
  });
}

/** A manager on its page. Its versions stay, each marked ended. The default rule is never turned off. */
export async function turnOffRule(db: Db, by: User, region: string, via: Via): Promise<Refused | { region: string; endedVersions: number }> {
  return db.transaction((tx) => turnOffRuleIn(tx, by, region, via));
}

/** In the caller's transaction. */
export async function turnOffRuleIn(tx: Tx, by: User, region: string, via: Via): Promise<Refused | { region: string; endedVersions: number }> {
  if (!canManage(by)) return refusedOf(RULES_COPY.manage);
  if (region === "*") return refusedOf(RULES_COPY.defaultStays);
  if (via === "tool") return refusedOf(RULES_COPY.offByTool);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('outreach_rule:' || ${region}))`);
  const gone = await tx.delete(outreachRules).where(eq(outreachRules.region, region)).returning({ version: outreachRules.currentVersion });
  if (gone.length === 0) return refusedOf(RULES_COPY.notOn(region));
  const ended = await tx
    .update(outreachRuleVersions)
    .set({ endedAt: new Date() })
    .where(and(eq(outreachRuleVersions.region, region), isNull(outreachRuleVersions.endedAt)))
    .returning({ id: outreachRuleVersions.id });
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.rule_turned_off", targetType: "outreach_rule", targetId: region, meta: { region, version: gone[0]!.version } });
  return { region, endedVersions: ended.length };
}

const LIBRARY_FILE = /^[A-Za-z0-9_-]{1,80}$/;

/** A record only: nothing ever waits for it. */
export async function noteChecked(
  db: Db,
  by: User,
  region: string,
  input: { note?: unknown; libraryFileId?: unknown },
  via: Via,
): Promise<Refused | { region: string; checkedAt: Date }> {
  if (!canManage(by)) return refusedOf(RULES_COPY.manage);
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note) return refusedOf(RULES_COPY.noteNeeded);
  if (note.length > NOTE_MAX) return refusedOf(RULES_COPY.noteTooLong);
  const file = typeof input.libraryFileId === "string" && input.libraryFileId.trim() ? input.libraryFileId.trim() : null;
  if (file && !LIBRARY_FILE.test(file)) return refusedOf(RULES_COPY.badFile);
  return db.transaction(async (tx) => {
    const at = new Date();
    const done = await tx
      .update(outreachRules)
      .set({ checkedBy: by.id, checkedAt: at, checkedNote: note, libraryFileId: file })
      .where(eq(outreachRules.region, region))
      .returning({ region: outreachRules.region });
    if (done.length === 0) return refusedOf(RULES_COPY.notOn(region));
    await writeAudit(tx, {
      actor: { type: "user", id: by.id },
      action: "outreach.rule_checked_noted",
      targetType: "outreach_rule",
      targetId: region,
      meta: { region, file: file !== null, via: viaOf(via) },
    });
    return { region, checkedAt: at };
  });
}
