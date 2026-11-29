/**
 * Phase 4's settings people change (0039), each with the default the founder ruled on
 * and each change audited. None of them is Codefox's own process: every one is a switch an install's
 * admins or a space's managers set.
 *
 * - **Ask**, for the organisation: on by default (question 2). An admin's switch.
 * - **Suite links**, one per product (Fennec, Arctic, Corsac), for the organisation: off where nobody chose
 *   (question 1), so an upgrade never switches a product's links on; an organisation made starts
 *   with each switched on (lib/brain/automatic.ts). An admin's switch. A product's links are live only while three
 *   things hold: Foxden Admin is connected, the product's origin is known, and its switch is on.
 * - **"Ask may read this space"** (`spaces.ask_reads`): on by default. Its managers' switch. It decides what AI may
 *   read, so it is set on screen only and never by an agent (phase 3's question 4); MCP shows it.
 *
 * The Ask switch decides whether Ask is offered; whether anything can answer is the box's (lib/ai/status.ts).
 */
import { and, eq } from "drizzle-orm";
import { SUITE_GRAPH_APPS, type SuiteGraphApp } from "@codefox/shared/contracts/suite-graph.ts";
import { adminConnected, env, suiteOrigins, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { askSettings, audit, spaces, suiteSettings, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { requireSpaceRight, type Viewer } from "@/lib/spaces/access";

/** Ask is offered where AI is set up until an admin switches it off (question 2). */
export const ASK_DEFAULT_ON = true;
/** A product's links are off where the organisation has no switch of its own (question 1); a new organisation starts with one, on. */
export const SUITE_LINKS_DEFAULT_ON = false;
/** Ask may read a space until its managers keep it out. */
export const ASK_READS_DEFAULT = true;

/** What a space that Ask may not read says, where Ask would have answered from it. */
export const ASK_READS_OFF_WORDS = "This space is not read by Ask.";

export class SettingRefused extends Error {}

async function actorKind(db: DbOrTx, viewer: Viewer): Promise<"person" | "agent" | null> {
  const [row] = await db.select({ kind: users.kind }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId)));
  return (row?.kind as "person" | "agent" | undefined) ?? null;
}

/** An admin's switch: refused for anyone else, and for an agent, which never sets what AI may do. */
async function requirePersonAdmin(db: DbOrTx, viewer: Viewer, what: string): Promise<void> {
  if (viewer.role !== "admin") throw new SettingRefused(`Only a manager can change ${what}.`);
  if ((await actorKind(db, viewer)) !== "person") throw new SettingRefused(`${what[0]!.toUpperCase()}${what.slice(1)} is changed by a person, on Settings.`);
}

export async function askOn(db: DbOrTx, organisationId: string): Promise<boolean> {
  const [row] = await db.select({ on: askSettings.askOn }).from(askSettings).where(eq(askSettings.organisationId, organisationId));
  return row?.on ?? ASK_DEFAULT_ON;
}

/** Switches Ask on or off for the admin's organisation. Unchanged writes nothing, not even an audit row. Answers whether it changed. */
export async function setAskOn(db: DbOrTx, admin: Viewer, on: boolean): Promise<boolean> {
  await requirePersonAdmin(db, admin, "whether people can ask");
  return db.transaction(async (tx) => {
    if ((await askOn(tx, admin.organisationId)) === on) return false;
    const set = { askOn: on, updatedBy: admin.id, updatedAt: new Date() };
    await tx.insert(askSettings).values({ organisationId: admin.organisationId, ...set }).onConflictDoUpdate({ target: askSettings.organisationId, set });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: admin.organisationId, actorId: admin.id, action: "ask.switch", subjectKind: "organisation", subjectId: admin.organisationId, detail: { to: on } });
    return true;
  });
}

export async function suiteSwitches(db: DbOrTx, organisationId: string): Promise<Record<SuiteGraphApp, boolean>> {
  const rows = await db.select({ app: suiteSettings.app, on: suiteSettings.linksOn }).from(suiteSettings).where(eq(suiteSettings.organisationId, organisationId));
  const out = Object.fromEntries(SUITE_GRAPH_APPS.map((a) => [a, SUITE_LINKS_DEFAULT_ON])) as Record<SuiteGraphApp, boolean>;
  for (const r of rows) if ((SUITE_GRAPH_APPS as readonly string[]).includes(r.app)) out[r.app] = r.on;
  return out;
}

/** Switches one product's links on or off for the admin's organisation. Unchanged writes nothing. Answers whether it changed. */
export async function setSuiteLinks(db: DbOrTx, admin: Viewer, app: SuiteGraphApp, on: boolean): Promise<boolean> {
  if (!(SUITE_GRAPH_APPS as readonly string[]).includes(app)) throw new SettingRefused("Links reach Fennec, Arctic and Corsac.");
  if (admin.role !== "admin") throw new SettingRefused("Only a manager can change which products pages link into.");
  return db.transaction(async (tx) => {
    if ((await suiteSwitches(tx, admin.organisationId))[app] === on) return false;
    const set = { linksOn: on, updatedBy: admin.id, updatedAt: new Date() };
    await tx.insert(suiteSettings).values({ organisationId: admin.organisationId, app, ...set }).onConflictDoUpdate({ target: [suiteSettings.organisationId, suiteSettings.app], set });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: admin.organisationId, actorId: admin.id, action: "suite.links", subjectKind: "organisation", subjectId: admin.organisationId, detail: { app, to: on } });
    return true;
  });
}

export interface SuiteProductState {
  app: SuiteGraphApp;
  /** The organisation's switch. */
  on: boolean;
  /** Where the product is, as this box knows it; null when nothing names it. */
  origin: string | null;
  /** Whether its links are live now: Admin connected, its origin known, its switch on. */
  live: boolean;
}

/** Each product's links for an organisation: its switch, its origin, and whether all three conditions hold. */
export async function suiteProducts(db: DbOrTx, organisationId: string, e: Env = env()): Promise<SuiteProductState[]> {
  const switches = await suiteSwitches(db, organisationId);
  const origins = suiteOrigins(e);
  const connected = adminConnected(e);
  return SUITE_GRAPH_APPS.map((app) => ({ app, on: switches[app], origin: origins[app], live: connected && origins[app] !== null && switches[app] }));
}

/** Whether Ask may read the space; null when there is no such space. */
export async function askReads(db: DbOrTx, spaceId: string): Promise<boolean | null> {
  const [row] = await db.select({ on: spaces.askReads }).from(spaces).where(eq(spaces.id, spaceId));
  return row ? row.on : null;
}

/**
 * Lets Ask read a space, or keeps it out. Its managers' (a personal space's owner too), never an agent's: an agent's
 * manage right does not reach a setting that decides what AI may read. Under the space's row lock, re-checking the
 * right there, as every space setting is (lib/spaces/write.ts). Unchanged writes nothing. Answers whether it changed.
 */
export async function setAskReads(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    await requireSpaceRight(tx, viewer, spaceId, "manage");
    if ((await actorKind(tx, viewer)) !== "person") throw new SettingRefused("Whether Ask may read a space is changed by a person who manages it, on its settings.");
    const [row] = await tx.select({ on: spaces.askReads }).from(spaces).where(eq(spaces.id, spaceId));
    if (row?.on === on) return false;
    await tx.update(spaces).set({ askReads: on }).where(eq(spaces.id, spaceId));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "space.ask_reads", subjectKind: "space", subjectId: spaceId, detail: { to: on } });
    return true;
  });
}
