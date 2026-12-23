import { and, asc, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { campaigns, forms, journeys, pages, plans, posts, sequences, shortLinks, type PlanObjectKind } from "@/lib/db/schema";
import { addPlanItem } from "@/lib/plans/items";
import { archivePlan, createPlan, type PlanInput, type PlanRow } from "@/lib/plans/plans";
import { ZONE, type SeedCtx } from "./ctx";

/**
 * After every other area: it gathers what they made, found by name, and one an area did not make is left
 * out. Putting a waiting thing in a plan releases nothing. Each plan is made by name, so a second run
 * makes nothing.
 */

const DAY = 86_400_000;

/** The first by id when a name repeats, or null. */
async function idByName(db: Db, table: PgTable & { id: PgColumn }, column: PgColumn, name: string, where?: SQL): Promise<string | null> {
  const [row] = await db.select({ id: table.id }).from(table as PgTable).where(and(eq(column, name), where)).orderBy(asc(table.id)).limit(1);
  return (row?.id as string | undefined) ?? null;
}

type Thing = [PlanObjectKind, string];

async function findThings(db: Db, wanted: readonly Thing[]): Promise<Array<[PlanObjectKind, string]>> {
  const found: Array<[PlanObjectKind, string]> = [];
  for (const [kind, name] of wanted) {
    const id =
      kind === "campaign" ? await idByName(db, campaigns, campaigns.name, name)
      : kind === "post" ? await idByName(db, posts, posts.name, name)
      : kind === "page" ? await idByName(db, pages, pages.name, name)
      : kind === "form" ? await idByName(db, forms, forms.name, name)
      : kind === "journey" ? await idByName(db, journeys, journeys.name, name)
      : kind === "short_link" ? await idByName(db, shortLinks, shortLinks.name, name)
      : kind === "sequence" ? await idByName(db, sequences, sequences.name, name)
      : null;
    if (id) found.push([kind, id]);
  }
  return found;
}

/** Live, or archived when `archived`; made when there is none. */
async function planNamed(db: Db, by: User, input: PlanInput & { name: string }, archived = false): Promise<PlanRow> {
  const [had] = await db
    .select()
    .from(plans)
    .where(and(eq(plans.name, input.name), archived ? isNotNull(plans.archivedAt) : isNull(plans.archivedAt)))
    .limit(1);
  if (had) return had;
  const made = await createPlan(db, by, input);
  if ("error" in made) throw new Error(`the demo's plan ${input.name}: ${made.error}`);
  return made;
}

async function fill(db: Db, by: User, plan: PlanRow, things: Array<[PlanObjectKind, string]>): Promise<void> {
  for (const [kind, id] of things) {
    const done = await addPlanItem(db, by, plan.id, kind, id);
    if ("error" in done) throw new Error(`the demo's plan ${plan.name}, ${kind} ${id}: ${done.error}`);
  }
}

/** In Larkmoor's zone, `days` from `now`. */
const dayIn = (now: Date, days: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now.getTime() + days * DAY));

/** In Larkmoor's zone; every area's copy names this day. */
function openDay(now: Date): string {
  const today = dayIn(now, 0);
  const year = Number(today.slice(0, 4));
  return today <= `${year}-03-19` ? `${year}-03-19` : `${year + 1}-03-19`;
}

export const SPRING_PLAN = "Spring open day";
export const AUTUMN_PLAN = "Autumn open day";

const SPRING_THINGS: readonly Thing[] = [
  ["page", "Spring open day"],
  ["form", "Open day RSVP"],
  ["journey", "Columbus open day invitations"],
  ["campaign", "Spring open day invitation"],
  ["campaign", "Spring open day, drafted by your agent"],
  ["post", "Spring open day: save the date"],
  ["post", "WhatsApp: open day reminder"],
  ["post", "Open day: three weeks to go"],
  ["post", "Open day countdown"],
  ["post", "Google: open day this month"],
  ["short_link", "Open day flyer"],
  ["short_link", "Open day on LinkedIn"],
  ["sequence", "New site openings"],
];

const AUTUMN_THINGS: readonly Thing[] = [
  ["page", "Autumn open day"],
  ["form", "Autumn open day RSVP"],
  ["short_link", "Autumn open day flyer"],
];

export async function seedPlans({ db, tamsin, now }: SeedCtx): Promise<void> {
  const spring = await planNamed(db, tamsin, {
    name: SPRING_PLAN,
    slug: "spring-open-day",
    brief:
      "Fill the Columbus showroom on Thursday 19 March. Trade buyers and operators opening a new site come to see the Ridgeway racking loaded, book a layout clinic and order at trade prices on the day. " +
      "The page and its RSVP form carry it; the invitation, the posts and the flyer bring people to the page; Tom's outreach asks new sites in person.",
    goalKind: "signups",
    goalTarget: 50,
    startsOn: dayIn(now, -21),
    endsOn: openDay(now),
    ownerId: tamsin.id,
    budgetMinor: 250_000,
    currency: "USD",
  });
  await fill(db, tamsin, spring, await findThings(db, SPRING_THINGS));

  const autumnThings = await findThings(db, AUTUMN_THINGS);
  const [archived] = await db.select({ id: plans.id }).from(plans).where(and(eq(plans.name, AUTUMN_PLAN), isNotNull(plans.archivedAt))).limit(1);
  if (!archived) {
    const autumn = await planNamed(db, tamsin, { name: AUTUMN_PLAN, slug: "autumn-open-day", brief: "The autumn open day at the Columbus showroom, and its RSVPs.", ownerId: tamsin.id });
    await fill(db, tamsin, autumn, autumnThings);
    const done = await archivePlan(db, tamsin, autumn.id);
    if ("error" in done) throw new Error(`the demo's plan ${AUTUMN_PLAN}: ${done.error}`);
  }
}
