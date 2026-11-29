/**
 * Demo data for local development and `scripts/demo.sh`: a fictional company
 * (the instance's first brand, whatever it is called), its leads, deals, partner,
 * templates and sequence, so the board, dashboard and reports look alive. Every
 * name is invented and every address is on the reserved `.example` domain.
 * Refuses to run in production.
 *
 * Run after `db:bootstrap`: DATABASE_URL=... SEED_OWNER_EMAIL=... npm run db:seed-demo
 */
import { asc } from "drizzle-orm";
import { newId } from "../src/common/ids";
import { db, sql } from "../src/db/client";
import { getSettings } from "../src/modules/settings/registry";
import { brands, deals, emailTemplates, optionListItems, pipelines, sequenceSteps, sequences, users } from "../src/db/schema";
import { createOrMergeContact } from "../src/modules/contacts/service";
import { createDeal, moveDealStage } from "../src/modules/deals/service";
import { createPartner } from "../src/modules/partners/service";
import { confirmPartnerPercentage } from "../src/modules/partners/commission";
import { recordPartnerPayout } from "../src/modules/partners/payouts";
import { recordActivity } from "../src/modules/activities/service";
import { advanceLeadStatus, createInboundLead, disqualifyLead, qualifyLead } from "../src/modules/leads/service";
import { getStageBySlug } from "../src/modules/pipelines/service";
import { createFirstResponseTask } from "../src/modules/tasks/service";

// The one production install that may hold demo data is a playground visitor's own (config/playground.ts):
// its compose runs this once after the migrate one-shot, so each visitor starts from the same neutral data.
if (process.env.NODE_ENV === "production" && process.env.PLAYGROUND_MODE !== "on") {
  console.error("Refusing to seed demo data in production.");
  process.exit(1);
}

// Stage slugs every seeded pipeline shares; scripts/bootstrap.mjs says why they stay.
const DEMO_DEALS = [
  { firstName: "Nina", lastName: "Hale", email: "nina@velmora-logistics.example", phone: "+1 202 555 0101", company: "Velmora Logistics", title: "second warehouse racking", stage: "qualified-opportunity", value: "18 000", message: "We are opening a second warehouse in spring and need racking and handling gear quoted." },
  { firstName: "Theo", lastName: "Marsh", email: "theo@tessaly-clinics.example", phone: "+1 202 555 0102", company: "Tessaly Clinics", title: "waiting room refit", stage: "qualified-opportunity", value: "25 000", message: "Five waiting rooms to refit. Can you supply and install?" },
  { firstName: "Priya", lastName: "Nand", email: "priya@quillbrook-foods.example", phone: "+1 202 555 0103", company: "Quillbrook Foods", title: "cold room shelving", stage: "proposal-commercials", value: "32 000", message: "We need new shelving in the cold rooms at both our sites. Could you survey them and quote?" },
  { firstName: "Lucas", lastName: "Brandt", email: "lucas@harnwick-events.example", phone: "+1 202 555 0104", company: "Harnwick Events", title: "venue seating", stage: "proposal-commercials", value: "15 000", message: "Stackable seating and storage cages for the new venue." },
  { firstName: "Grace", lastName: "Oduya", email: "grace@orrinfield-motors.example", phone: "+1 202 555 0105", company: "Orrinfield Motors", title: "workshop fit-out", stage: "negotiation-decision", value: "45 000", message: "We are refitting our service workshop: benches, racking and a tool storage wall. Could you quote?" },
  { firstName: "Hana", lastName: "Sato", email: "hana@brennow-textiles.example", phone: "+1 202 555 0106", company: "Brennow Textiles", title: "annual supply contract", stage: "closed-won", value: "60 000", message: "" },
  { firstName: "Felix", lastName: "Moreau", email: "felix@cadrell-consulting.example", phone: "+1 202 555 0107", company: "Cadrell Consulting", title: "office furniture", stage: "closed-lost", value: "9 000", message: "" },
] as const;

const P = (text: string) => `<p style="margin:0 0 16px 0;">${text}</p>`;
const SIGN = P("Best regards,<br/>{{senderName}}");
const TEMPLATES = [
  { slug: "website-ack", name: "Website acknowledgment", subject: "We received your request", body: P("Hi {{firstName}},") + P("Thanks for reaching out to {{brandName}}. Someone from the team will reply within one business day.") + SIGN },
  { slug: "followup-1", name: "Follow-up 1", subject: "Quick question about your request", body: P("Hi {{firstName}},") + P("Would a short call this week work, so we can quote {{companyName}} properly?") + SIGN },
  { slug: "followup-2", name: "Follow-up 2", subject: "Ideas for {{companyName}}", body: P("Hi {{firstName}},") + P("Happy to send a few options if that is easier than a call.") + SIGN },
  { slug: "followup-3", name: "Follow-up 3 (last)", subject: "Closing the loop", body: P("Hi {{firstName}},") + P("This is my last note. If the project comes back, just reply to this email.") + SIGN },
];

/** What a fresh install leaves empty and a demo should show: templates, a sequence, milestone steps and paper kinds. */
async function seedProcess(brandId: string, pipelineId: string): Promise<void> {
  await db
    .insert(emailTemplates)
    .values(TEMPLATES.map((t) => ({ id: newId("tpl"), brandId, language: "en" as const, slug: t.slug, name: t.name, subject: t.subject, bodyHtml: t.body })))
    .onConflictDoNothing();
  const [sequence] = await db
    .insert(sequences)
    .values({
      id: newId("seq"),
      brandId,
      slug: "website-followup",
      name: "Website lead follow-up",
      description: "3-step follow-up for website leads that have not moved on from New.",
    })
    .onConflictDoNothing()
    .returning({ id: sequences.id });
  if (sequence) {
    await db.insert(sequenceSteps).values(
      [2, 3, 4].map((delayBusinessDays, position) => ({
        id: newId("sst"),
        sequenceId: sequence.id,
        position,
        templateSlug: `followup-${position + 1}`,
        delayBusinessDays,
      })),
    );
  }
  await db
    .insert(optionListItems)
    .values([
      { list: `milestone_step:${pipelineId}`, key: "site_visit_held", label: "Site visit held", position: 1 },
      { list: `milestone_step:${pipelineId}`, key: "quote_sent", label: "Quote sent", position: 2 },
      { list: `paper_kind:${pipelineId}`, key: "nda", label: "NDA", position: 1 },
      { list: `paper_kind:${pipelineId}`, key: "contract", label: "Contract", position: 2, role: "closes" },
    ])
    .onConflictDoNothing();
}

/** The first admin, as a fresh install's sign-in would make them: nothing else here has anyone to own a deal. */
async function ensureOwner() {
  const existing = (await db.select().from(users).limit(1))[0];
  if (existing) return existing;
  const email = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase();
  if (!email) throw new Error("No owner: set SEED_OWNER_EMAIL.");
  // DEMO_NAME is the playground's one name for its visitor, the same in every app's seed.
  const name = process.env.DEMO_NAME?.trim() || process.env.SEED_OWNER_NAME?.trim() || "Demo User";
  return (await db.insert(users).values({ id: newId("usr"), email, name, role: "admin" }).returning())[0]!;
}

async function main(): Promise<void> {
  // The dialling region and business clock may be the instance's own rows, remembered by a settings read.
  await getSettings(db);
  const existing = await db.select({ id: deals.id }).from(deals).limit(1);
  if (existing.length > 0) {
    console.log("Deals already exist — skipping demo seed.");
    await sql.end();
    return;
  }

  const pipeline = (await db.select().from(pipelines).orderBy(asc(pipelines.position)).limit(1))[0];
  if (!pipeline) throw new Error("Pipelines missing: run `npm run db:bootstrap` first.");
  const owner = await ensureOwner();
  await seedProcess(pipeline.brandId, pipeline.id);

  for (const lead of DEMO_DEALS) {
    await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(tx, {
        firstName: lead.firstName,
        lastName: lead.lastName,
        email: lead.email,
        phone: lead.phone,
        companyName: lead.company,
        preferredLanguage: "en",
        source: "website",
        sourceDetail: "demo-data",
      });
      const dealId = await createDeal(
        tx,
        {
          title: `${lead.company}: ${lead.title}`,
          pipelineId: pipeline.id,
          contactId,
          // A pipeline's first stage may be the Pulse handoff trigger, and
          // `createDeal` refuses to open a deal there without an owner.
          ownerId: owner.id,
          value: lead.value,
          currency: "USD",
        },
        { actorUserId: owner.id, source: "demo" },
      );
      if (lead.message) {
        await recordActivity(tx, {
          kind: "note",
          subjectType: "deal",
          subjectId: dealId,
          contactId,
          dealId,
          title: "Website message",
          body: lead.message,
        });
      }
      if (lead.stage === "qualified-opportunity") {
        await createFirstResponseTask(tx, { contactId, dealId, ownerId: owner.id });
      } else {
        const target = await getStageBySlug(tx, pipeline.id, lead.stage);
        if (!target) throw new Error(`The pipeline has no stage ${lead.stage}.`);
        await moveDealStage(tx, {
          dealId,
          toStageId: target.id,
          actorUserId: owner.id,
          lostReason: lead.stage === "closed-lost" ? "Budget postponed to next quarter" : undefined,
          agreedStartAt: lead.stage === "closed-won" ? new Date() : undefined,
        });
      }
      console.log(`  + ${lead.company} (${lead.stage})`);
    });
  }

  // Inbound leads bucket — un-triaged enquiries that have NOT entered the pipeline,
  // so the /leads page and the My Week "New leads" tile demo with real data. One is
  // qualified into a deal, one disqualified, so all three statuses show.
  const INBOUND_LEADS = [
    { firstName: "Mateo", lastName: "Ruiz", email: "mateo@pennard-academy.example", phone: "+1 202 555 0111", company: "Pennard Academy", message: "We are refitting two classrooms and want a quote for desks and storage.", outcome: "outreach_attempted" },
    { firstName: "Sofia", lastName: "Lind", email: "sofia@saltmere-foods.example", phone: "+1 202 555 0112", company: "Saltmere Foods", message: "We need boltless shelving for our dry store. Please call me back.", outcome: "contacted" },
    { firstName: "Owen", lastName: "Pryce", email: "owen@dunbeck-realty.example", phone: "+1 202 555 0113", company: "Dunbeck Realty", message: "Office move in June, looking for a furniture package.", outcome: "contacted" },
    { firstName: "Aisha", lastName: "Bello", email: "aisha@ravelin-freight.example", phone: "+1 202 555 0114", company: "Ravelin Freight", message: "We are moving into a bigger depot and want racking quoted. Can someone walk the site with us?", outcome: "discovery" },
    { firstName: "Elena", lastName: "Voss", email: "elena@costalune-imports.example", phone: "+1 202 555 0115", company: "Costalune Imports", message: "Interested in a supply contract for our three stores.", outcome: "converted" },
    { firstName: "Promo", lastName: "Bot", email: "promo@cheap-links.example", phone: "", company: "SEO Links", message: "Buy backlinks!!!", outcome: "disqualified" },
  ] as const;

  for (const l of INBOUND_LEADS) {
    await db.transaction(async (tx) => {
      const { leadId } = await createInboundLead(tx, {
        firstName: l.firstName,
        lastName: l.lastName,
        email: l.email,
        phone: l.phone || undefined,
        companyName: l.company,
        brandId: pipeline.brandId,
        source: "website",
        sourceDetail: "demo-data",
        message: l.message,
        createSlaTask: false,
        actorUserId: owner.id,
      });
      // Walk the lead to the stage its outcome implies.
      if (l.outcome === "outreach_attempted") {
        await advanceLeadStatus(tx, { leadId, to: "outreach_attempted", actorUserId: owner.id });
      } else if (l.outcome === "contacted") {
        await advanceLeadStatus(tx, { leadId, to: "contacted", actorUserId: owner.id });
      } else if (l.outcome === "discovery") {
        await advanceLeadStatus(tx, { leadId, to: "contacted", actorUserId: owner.id });
        await advanceLeadStatus(tx, { leadId, to: "discovery_booked", actorUserId: owner.id });
      } else if (l.outcome === "converted") {
        await advanceLeadStatus(tx, { leadId, to: "contacted", actorUserId: owner.id });
        await advanceLeadStatus(tx, { leadId, to: "discovery_booked", actorUserId: owner.id });
        await advanceLeadStatus(tx, { leadId, to: "discovery_completed", actorUserId: owner.id });
      }
      if (l.outcome === "converted") {
        await qualifyLead(tx, {
          leadId,
          deal: {
            title: `${l.company}: supply contract`,
            pipelineId: pipeline.id,
            contactId: "", // overridden from the lead
            currency: "USD",
            // Same reason as the block above.
            ownerId: owner.id,
          },
          actorUserId: owner.id,
        });
      } else if (l.outcome === "disqualified") {
        await disqualifyLead(tx, {
          leadId,
          reasonCode: "spam",
          reason: "Spam / not a real enquiry",
          actorUserId: owner.id,
        });
      }
      console.log(`  + lead: ${l.company} (${l.outcome})`);
    });
  }

  await seedReferralPartner(owner.id, pipeline.id);

  console.log("Demo data seeded.");
  await sql.end();
}

const DAY = 86_400_000;
/** A calendar date some days back, so a payout is never older than the demo's own clock. */
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

/**
 * One partner-attributed deal, with its split confirmed and a payout against
 * it. Nothing in the seed produced one, so the deal page's referral-split and
 * payout cards -- and the Partners list's net-paid column -- were the only
 * surfaces in the app you could not look at locally. They had to be eyeballed
 * on a real environment after every change, which is exactly the review nobody
 * does.
 */
async function seedReferralPartner(ownerId: string, pipelineId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const brand = (await tx.select().from(brands).limit(1))[0];
    if (!brand) return;

    const { contactId: partnerContactId, companyId: partnerCompanyId } =
      await createOrMergeContact(tx, {
        firstName: "Ivo",
        lastName: "Renner",
        email: "ivo@ostrel-freight.example",
        phone: "+1 202 555 0121",
        companyName: "Ostrel Freight",
        preferredLanguage: "en",
        source: "referral",
        sourceDetail: "demo-data",
      });
    const { partnerId } = await createPartner(tx, {
      contactId: partnerContactId,
      companyId: partnerCompanyId,
      brandId: brand.id,
      ownerId,
      name: "Ostrel Freight",
      partnershipNature: "Introduces logistics operators fitting out new sites",
      commissionPct: "5",
      agreementSigned: true,
      location: "North America",
      actorUserId: ownerId,
    });

    const { contactId } = await createOrMergeContact(tx, {
      firstName: "Maja",
      lastName: "Norrby",
      email: "maja@norvik-retail.example",
      phone: "+1 202 555 0122",
      companyName: "Norvik Retail",
      preferredLanguage: "en",
      source: "referral",
      sourceDetail: "demo-data",
    });
    const dealId = await createDeal(
      tx,
      {
        title: "Norvik Retail: store roll-out",
        pipelineId,
        contactId,
        ownerId,
        value: "40 000",
        currency: "USD",
      },
      { actorUserId: ownerId, source: "demo", partnerId },
    );
    // Won, as a deal a partner has been paid on must be: the roll-out started two weeks after it was agreed.
    const won = await getStageBySlug(tx, pipelineId, "closed-won");
    if (!won) throw new Error("The pipeline has no stage closed-won.");
    await moveDealStage(tx, { dealId, toStageId: won.id, actorUserId: ownerId, agreedStartAt: new Date(Date.now() + 14 * DAY) });
    const actor = { userId: ownerId, role: "admin" as const };
    // A plain 5% partner share, so the card renders with real numbers rather than nulls.
    await confirmPartnerPercentage(tx, { dealId, partnerPct: "5" }, actor);
    await recordPartnerPayout(
      tx,
      { dealId, amountCentimes: "80000", paidOn: daysAgo(20), reference: "demo-payout-1" },
      actor,
    );
    // A clawback is a negative payout; the cards render it distinctly, and the
    // net-paid column has to stay correct with one in the ledger.
    await recordPartnerPayout(
      tx,
      {
        dealId,
        amountCentimes: "-15000",
        paidOn: daysAgo(13),
        reference: "demo-clawback-1",
        notes: "Partial refund on the first invoice",
      },
      actor,
    );
    console.log("  + referral partner: Ostrel Freight -> Norvik Retail (share + payout + clawback)");
  });
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
