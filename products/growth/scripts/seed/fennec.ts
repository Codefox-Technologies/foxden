import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { GrowthCompany, GrowthContact, GrowthDeal, GrowthHandedSequence, GrowthLeadStage, GrowthPipeline } from "@codefox/shared/contracts/growth-fennec.ts";
import { env } from "@/lib/config/env";
import { readFennec } from "@/lib/fennec/mirror";
import { practiceUrl, readPracticeBook, writePracticeBook, type PracticeBook } from "@/lib/fennec/practice";
import { readDeals } from "@/lib/revenue/deals";
import { readCompanies } from "@/lib/scoring/companies";
import type { SeedCtx } from "./ctx";
import { seedRevenueLast } from "./revenue";

/**
 * Only with `FENNEC_FAKE_DIR` set, once every other part has seeded; nothing leaves the box. It writes
 * what the demo's Fennec holds, then Growth reads it through the link as the worker does. The book is
 * written once: a second run finds it and leaves it.
 */
export async function seedPracticeFennec(ctx: Pick<SeedCtx, "db" | "now">): Promise<PracticeBook | null> {
  const dir = env().FENNEC_FAKE_DIR;
  if (!dir) {
    console.log("Fennec: FENNEC_FAKE_DIR is not set, so the demo is not linked to the practice Fennec.");
    await seedRevenueLast(ctx);
    return null;
  }
  const { db } = ctx;
  // A database that has never read the practice Fennec gets a book of its own: one an earlier database
  // left in the folder names other deals, and the full read below would mark every one of this database's
  // deals gone.
  const [link] = (await db.execute(sql`SELECT first_read_at FROM fennec_link WHERE id = 1`)) as unknown as Array<{ first_read_at: string | null }>;
  if (!link?.first_read_at || readPracticeBook(dir).contacts.length === 0) writePracticeBook(dir, await bookFromDemo(ctx));
  // As the worker reads: the contacts, the deals in full (so a deal Fennec no longer has is marked), the
  // companies.
  await readFennec(db, { fullRead: true, maxPages: 40 });
  await readDeals(db, { full: true });
  await readCompanies(db);
  // Last: the deals read are due again, and every part that changes what credit reads has run.
  await seedRevenueLast(ctx);
  return readPracticeBook(dir);
}

/** A stable number in [0, n) from a key. */
const pick = (key: string, n: number) => parseInt(createHash("sha256").update(`fennec:${key}`).digest("hex").slice(0, 8), 16) % n;
const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
const VERTICALS = ["Warehousing", "Logistics", "Manufacturing", "Retail", "Trade supply"];
const SIZES = ["11-50", "51-200", "201-500"];

/** The sequence outreach's hand-over draft was made from (scripts/seed/outbound.ts). */
const HANDED_ID = "fseq_trade_counter";

async function bookFromDemo({ db, now }: Pick<SeedCtx, "db" | "now">): Promise<PracticeBook> {
  // They get a Fennec id only when they have none.
  await db.execute(sql`UPDATE contacts c SET fennec_contact_id = 'fen_demo_handed_' || e.n
    FROM (SELECT contact_id, row_number() OVER (ORDER BY fennec_enrolment_id) - 1 AS n FROM enrolments WHERE entered_via = 'handover' AND fennec_enrolment_id IS NOT NULL) e
    WHERE c.id = e.contact_id AND c.fennec_contact_id IS NULL`);

  const deals = (await db.execute(sql`SELECT * FROM fennec_deals WHERE gone_at IS NULL ORDER BY id`)) as unknown as Array<Record<string, unknown>>;
  // As the book is written: the parts above wrote their rows a moment ago, to the microsecond, and a read
  // never takes a copy older than the one it holds.
  const written = new Date().toISOString();
  const companyOf = new Map<string, string>();
  for (const d of deals) for (const p of (d.contact_fennec_ids as string[]) ?? []) if (d.company_id && !companyOf.has(p)) companyOf.set(p, String(d.company_id));

  const people = (await db.execute(sql`
    SELECT fennec_contact_id AS id, email, first_name, last_name, company, archived_at, fennec_lead_stage, fennec_company_id, created_at
    FROM contacts WHERE fennec_contact_id IS NOT NULL ORDER BY fennec_contact_id`)) as unknown as Array<Record<string, string | null>>;
  const stamp = iso(new Date(now.getTime() - 3_600_000))!;
  const owner = "tom@larkmoor-supply.example";
  const contacts: GrowthContact[] = people.map((p) => {
    const id = p.id!;
    return {
      id,
      email: p.email!,
      firstName: p.first_name,
      lastName: p.last_name,
      company: p.company,
      jobTitle: ["Operations manager", "Buyer", "Warehouse lead", "Facilities manager"][pick(`job:${id}`, 4)]!,
      leadSource: id.startsWith("fen_dana") ? "Website" : "Trade show",
      leadStage: p.fennec_lead_stage,
      companyId: companyOf.get(id) ?? p.fennec_company_id ?? null,
      unsubscribedAt: null,
      archivedAt: iso(p.archived_at),
      updatedAt: stamp,
      url: practiceUrl("contacts", id),
      country: "United States",
      phoneCountry: "US",
      hasPhone: pick(`phone:${id}`, 4) !== 0,
      doNotCall: false,
      emailStatus: "valid",
      ownerEmail: owner,
      leadId: null,
      inbound: id.startsWith("fen_dana"),
    };
  });

  const book: PracticeBook = {
    contacts,
    stops: {},
    deals: deals.map(
      (d): GrowthDeal => ({
        id: String(d.id),
        title: String(d.title),
        status: d.status as GrowthDeal["status"],
        valueMinor: d.value_minor === null ? null : Number(d.value_minor),
        currency: String(d.currency),
        openedAt: iso(d.opened_at as string)!,
        wonAt: iso(d.won_at as string | null),
        lostAt: iso(d.lost_at as string | null),
        signedAt: iso(d.signed_at as string | null),
        contactIds: (d.contact_fennec_ids as string[]) ?? [],
        companyId: (d.company_id as string | null) ?? null,
        companyName: (d.company_name as string | null) ?? null,
        isTest: Boolean(d.is_test),
        updatedAt: written,
        url: practiceUrl("deals", String(d.id)),
        pipelineId: (d.pipeline_id as string | null) ?? null,
        stageId: (d.stage_id as string | null) ?? null,
        stageEnteredAt: iso(d.stage_entered_at as string | null),
      }),
    ),
    companies: [],
    ...(await stagesOf(db)),
    defaultCurrency: "USD",
    timeZone: "America/New_York",
    sequences: [],
    handedAt: null,
    leads: {},
    notes: {},
    batches: [],
  };

  const seen = new Map<string, GrowthCompany>();
  for (const d of book.deals) {
    if (!d.companyId || seen.has(d.companyId)) continue;
    const name = d.companyName ?? d.companyId;
    seen.set(d.companyId, {
      id: d.companyId,
      name,
      websiteHost: `${name.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.example`,
      vertical: VERTICALS[pick(`v:${d.companyId}`, VERTICALS.length)]!,
      companySize: SIZES[pick(`s:${d.companyId}`, SIZES.length)]!,
      location: "United States",
      isTest: false,
      updatedAt: stamp,
      url: practiceUrl("companies", d.companyId),
    });
  }
  book.companies = [...seen.values()];

  const handed = (await db.execute(sql`
    SELECT s.id AS sequence_id, s.created_at, e.fennec_enrolment_id, c.fennec_contact_id, e.next_at
    FROM sequences s JOIN enrolments e ON e.sequence_id = s.id AND e.entered_via = 'handover' JOIN contacts c ON c.id = e.contact_id
    WHERE s.name = 'From Fennec: Trade counter follow-up' AND c.fennec_contact_id IS NOT NULL ORDER BY e.fennec_enrolment_id`)) as unknown as Array<Record<string, string>>;
  if (handed.length) {
    const sequence: GrowthHandedSequence = {
      id: HANDED_ID,
      slug: "trade-counter-follow-up",
      name: "Trade counter follow-up",
      description: "For people who came to the trade counter and asked for a quote.",
      isActive: true,
      steps: [
        { position: 0, delayBusinessDays: 0, templateSlug: "trade-counter-thanks", subject: "Thanks for coming in, {{firstName}}", body: "Hello {{firstName}},\n\nThanks for coming to the trade counter. Your quote is attached; ask me anything about it.\n\nTom" },
        { position: 1, delayBusinessDays: 3, templateSlug: "trade-counter-check-in", subject: "Any questions on the quote?", body: "Hello {{firstName}},\n\nDid the quote cover what you need? I can hold the prices to the end of the month.\n\nTom" },
      ],
      enrolments: handed.map((h) => ({ id: h.fennec_enrolment_id!, contactId: h.fennec_contact_id!, dealId: null, currentStep: 0, nextRunAt: iso(h.next_at ?? null) })),
    };
    book.sequences = [sequence];
    book.handedAt = iso(handed[0]!.created_at!);
    await db.execute(sql`UPDATE sequences SET fennec_sequence_id = ${HANDED_ID} WHERE id = ${handed[0]!.sequence_id} AND fennec_sequence_id IS NULL`);
  }
  return book;
}

/** The stage names the journeys part read from its deals. */
async function stagesOf(db: SeedCtx["db"]): Promise<{ pipelines: GrowthPipeline[]; leadStages: GrowthLeadStage[] }> {
  const rows = (await db.execute(sql`SELECT kind, id, pipeline_id, name, position, won, lost, archived FROM fennec_stage_names WHERE gone_at IS NULL ORDER BY kind, position, id`)) as unknown as Array<{
    kind: string;
    id: string;
    pipeline_id: string | null;
    name: string;
    position: number;
    won: boolean;
    lost: boolean;
    archived: boolean;
  }>;
  const pipelines: GrowthPipeline[] = rows
    .filter((r) => r.kind === "pipeline")
    .map((p) => ({
      id: p.id,
      name: p.name,
      archived: p.archived,
      stages: rows.filter((s) => s.kind === "deal_stage" && s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, position: s.position, won: s.won, lost: s.lost, archived: s.archived })),
    }));
  const leadStages = rows.filter((r) => r.kind === "lead_stage").map((l) => ({ key: l.id, name: l.name, position: l.position }));
  return { pipelines, leadStages };
}
