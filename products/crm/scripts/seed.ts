/**
 * Idempotent production seed: the Codefox brand and pipeline, its English
 * email templates and commercial settings (seed-instance-values.ts), the website
 * follow-up sequence, shipped automation presets, webhook endpoint
 * rows, and — when no user exists — the first admin account from
 * SEED_OWNER_* env (none at all when SEED_OWNER_EMAIL is unset).
 *
 * Run: DATABASE_URL=... npm run db:seed
 */
import { eq, sql as dsql } from "drizzle-orm";
import { newId } from "../src/common/ids";
import { db, sql } from "../src/db/client";
import {
  appSettings,
  automationRules,
  brands,
  emailTemplates,
  optionListItems,
  picklistOptions,
  pipelineStages,
  pipelines,
  sequenceSteps,
  sequences,
  users,
  webhookEndpoints,
  type RuleAction,
} from "../src/db/schema";
import type { StageRole } from "../src/modules/pipelines/roles";
import { INSTANCE_SETTINGS, INSTANCE_TEMPLATES, type TemplateSeed } from "./seed-instance-values";

async function ensureBrand(slug: string, name: string, fromEmail: string | null): Promise<string> {
  const existing = await db.select().from(brands).where(eq(brands.slug, slug)).limit(1);
  if (existing[0]) return existing[0].id;
  const id = newId("brd");
  await db.insert(brands).values({ id, slug, name, fromEmail, fromName: name });
  console.log(`  + brand ${name}`);
  return id;
}

interface StageSeed {
  name: string;
  slug: string;
  isWon?: boolean;
  isLost?: boolean;
  pulseHandoffTrigger?: boolean;
  probability?: number;
  role?: StageRole;
  showsOwnName?: boolean;
}

async function ensurePipeline(
  brandId: string,
  slug: string,
  name: string,
  position: number,
  stages: StageSeed[],
): Promise<void> {
  const existing = await db.select().from(pipelines).where(eq(pipelines.slug, slug)).limit(1);
  if (existing[0]) return;
  const id = newId("pip");
  await db.insert(pipelines).values({ id, brandId, slug, name, position });
  await db.insert(pipelineStages).values(
    stages.map((s, i) => ({
      id: newId("stg"),
      pipelineId: id,
      name: s.name,
      slug: s.slug,
      position: i,
      isWon: s.isWon ?? false,
      isLost: s.isLost ?? false,
      pulseHandoffTrigger: s.pulseHandoffTrigger ?? false,
      probability: s.probability ?? null,
      role: s.role ?? null,
      showsOwnName: s.showsOwnName ?? true,
      // Codefox's won stages ask for a company, as migration 0197 writes on every won stage before it (DEAL-16).
      needsCompany: s.isWon ?? false,
    })),
  );
  console.log(`  + pipeline ${name} (${stages.length} stages)`);
}

async function ensureTemplate(brandId: string, t: TemplateSeed): Promise<void> {
  const existing = await db
    .select({ id: emailTemplates.id })
    .from(emailTemplates)
    .where(eq(emailTemplates.brandId, brandId));
  // cheap check by slug+language against fetched set
  const rows = await db.select().from(emailTemplates).where(eq(emailTemplates.brandId, brandId));
  if (rows.some((r) => r.slug === t.slug && r.language === t.language)) return;
  void existing;
  await db.insert(emailTemplates).values({
    id: newId("tpl"),
    brandId,
    language: t.language,
    slug: t.slug,
    name: t.name,
    subject: t.subject,
    bodyHtml: t.bodyHtml,
  });
}

async function ensureSequence(
  brandId: string,
  slug: string,
  name: string,
  description: string,
  steps: Array<{ templateSlug: string; delayBusinessDays: number }>,
): Promise<void> {
  const existing = await db.select().from(sequences).where(eq(sequences.slug, slug)).limit(1);
  if (existing[0]) return;
  const id = newId("seq");
  await db.insert(sequences).values({ id, brandId, slug, name, description });
  await db.insert(sequenceSteps).values(
    steps.map((s, i) => ({
      id: newId("sst"),
      sequenceId: id,
      position: i,
      templateSlug: s.templateSlug,
      delayBusinessDays: s.delayBusinessDays,
    })),
  );
  console.log(`  + sequence ${name}`);
}

async function ensureRule(
  name: string,
  brandId: string | null,
  trigger: string,
  conditions: Record<string, unknown>,
  actions: RuleAction[],
  enabled = true,
): Promise<void> {
  const rows = await db.select().from(automationRules);
  if (rows.some((r) => r.name === name)) return;
  await db.insert(automationRules).values({
    id: newId("rul"),
    brandId,
    name,
    trigger: trigger as never,
    conditions,
    actions,
    enabled,
  });
  console.log(`  + rule ${name}${enabled ? "" : " (disabled)"}`);
}

async function main(): Promise<void> {
  console.log("Seeding…");

  const codefoxId = await ensureBrand("codefox", "Codefox", "hello@codefox.ai");

  // A lead is worked in the leads bucket (New → … → Discovery Completed) and
  // converts into a deal at Qualified Opportunity; the deal pipeline runs from
  // there (Bastian's 2026-07-29 model).
  await ensurePipeline(codefoxId, "codefox-services", "Codefox Services", 0, [
    // Each open stage's role is what the rules read (Anselm); the
    // seeded names read the partner portal's own words (migration 0137).
    { name: "Qualified", slug: "qualified-opportunity", pulseHandoffTrigger: true, probability: 5, role: "qualified", showsOwnName: false },
    { name: "Scoping / Audit", slug: "scoping-audit", probability: 10, role: "scoping" },
    { name: "POC", slug: "poc", probability: 15, role: "trial" },
    { name: "Proposal & Commercials", slug: "proposal-commercials", probability: 20, role: "proposal", showsOwnName: false },
    { name: "Negotiation / Decision", slug: "negotiation-decision", probability: 30, role: "negotiation", showsOwnName: false },
    { name: "Closed Won", slug: "closed-won", isWon: true, probability: 100, showsOwnName: false },
    { name: "Closed Lost", slug: "closed-lost", isLost: true, probability: 0, showsOwnName: false },
  ]);

  // Codefox's own settings, which used to be the product's fallbacks (Anselm,
  // migrations 0138, 0149 and 0160 write the same on an instance already
  // running). Written once: a value set since is the instance's. The lead
  // sources carry 0149's mark: offered, not enforced, until an admin saves them.
  await db
    .insert(appSettings)
    .values([
      { key: "partner_commission_pool_pct", value: INSTANCE_SETTINGS.partnerCommissionPoolPct },
      { key: "partner_terms_note", value: INSTANCE_SETTINGS.partnerTermsNote },
      // The pool split three ways, two when the head of sales brought the partner (migration 0201, PART-06).
      { key: "partner_pool_split", value: "partner_owner_and_head_of_sales" },
      // A Lusha prospect is ready to import with a mobile and a work email (migration 0212, INT-09).
      { key: "prospect_ready_when", value: "both" },
      // What Codefox's partners read for the meeting-held step (migration 0214).
      { key: "portal_step_words", value: "discovery_held=Discovery held" },
      { key: "currencies", value: "USD,AED" },
      { key: "default_pipeline", value: "codefox-services" },
      // Corwin, (migration 0147): every channel but a CSV import gets the reply task and the pop-up, and everyone hears of a partnership lead.
      { key: "reply_task_sources", value: "website,outbound,referral,manual" },
      { key: "new_lead_alert_sources", value: "website,outbound,referral,manual" },
      { key: "partner_lead_alerts", value: "everyone" },
      { key: "expected_commission_pct", value: INSTANCE_SETTINGS.expectedCommissionPct },
      // Reports shows Calls, Sales cycle and Engagement (migration 0160, REP-11).
      { key: "report_tabs_off", value: "meetings,overview,leads" },
      // Corwin, (migration 0166): /dashboard opens the Sales cycle dashboard here; a fresh install opens the built-in.
      { key: "default_dashboard", value: "sales_cycle" },
      // DEAL-04 (migration 0198): Codefox numbers each opportunity's quotes from 1.
      { key: "quote_numbering", value: "per_opportunity" },
      // How Codefox's outbound agent's Slack posts begin (migration 0199, Day 8 D3); a fresh install's agent has none.
      { key: "outbound_agent_post_formats", value: "SDR ·;SDR readout;Pre-sit page" },
    ])
    .onConflictDoNothing();
  // Where each company size band starts, which LinkedIn capture and Lusha map a headcount by (migration 0202, PLAT-16).
  await db
    .insert(picklistOptions)
    .values(
      ([["micro_sme", 1], ["sme", 50], ["mid_market", 250], ["enterprise", 1000], ["large_enterprise", 5000]] as const).map(([value, minHeadcount]) => ({
        list: "company_size",
        value,
        minHeadcount,
      })),
    )
    .onConflictDoNothing();
  // Codefox converts a lead only once its discovery meeting has sat: the
  // meeting-held stage alone, as migration 0145 writes on its instance (a
  // database migrated before this seed had no brand, so it got the neutral set).
  await db.execute(
    dsql`UPDATE option_list_items SET converts = (role = 'meeting_held') WHERE list = 'lead_stage'`,
  );
  // Both meeting stages are worked on the Opportunities board, as migration
  // 0196 writes where a brand exists (PROC-14).
  await db.execute(
    dsql`UPDATE option_list_items SET on_board = (role IN ('meeting_booked', 'meeting_held')) WHERE list = 'lead_stage'`,
  );
  // Codefox's milestone steps on its pipeline, as migration 0170 writes them on
  // its instance (PROC-08): the commercial discussion is filled in by negotiation.
  const [services] = await db.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.slug, "codefox-services"));
  if (services) {
    const steps: Array<[string, string, string | null]> = [
      ["nda_sent", "NDA sent", null],
      ["nda_signed", "NDA signed", null],
      ["scoping_call_held", "Scoping call held", null],
      ["audit_findings_held", "Audit findings meeting held", null],
      ["commercial_discussion_held", "Commercial discussion held", "negotiation"],
    ];
    await db
      .insert(optionListItems)
      .values(steps.map(([key, label, role], i) => ({ list: `milestone_step:${services.id}`, key, label, position: i + 1, role })))
      .onConflictDoNothing();
  }
  // Its paper kinds, as migration 0171 writes them on a running instance (DEAL-01): the SOW closes the deal.
  if (services) {
    await db
      .insert(optionListItems)
      .values([
        { list: `paper_kind:${services.id}`, key: "nda", label: "NDA", position: 1 },
        { list: `paper_kind:${services.id}`, key: "sow", label: "SOW", position: 2, role: "closes" },
      ])
      .onConflictDoNothing();
  }
  const sources = await db
    .insert(appSettings)
    .values({ key: "lead_sources", value: "lusha,linkedin,sales_navigator,fullenrich,referral,website" })
    .onConflictDoNothing()
    .returning({ key: appSettings.key });
  if (sources.length) await db.insert(appSettings).values({ key: "lead_sources_unsaved", value: "true" }).onConflictDoNothing();

  for (const t of INSTANCE_TEMPLATES) await ensureTemplate(codefoxId, t);
  console.log(`  templates ensured (${INSTANCE_TEMPLATES.length})`);

  await ensureSequence(
    codefoxId,
    "website-followup",
    "Website lead follow-up",
    "3-step follow-up for website leads that have not advanced past New.",
    [
      { templateSlug: "followup-1", delayBusinessDays: 2 },
      { templateSlug: "followup-2", delayBusinessDays: 3 },
      { templateSlug: "followup-3", delayBusinessDays: 4 },
    ],
  );

  // Shipped automation presets. The SLA first-response task
  // itself is created directly by the capture service.
  // The only seeded rule that writes to somebody OUTSIDE the company, and the
  // only one that ships switched off.
  //
  // Its two actions mail the prospect an acknowledgement and enrol them in a
  // three-step sequence — and the templates behind both are Codefox's own,
  // naming Codefox's own offer. On this instance that is correct. On a fresh
  // install it means the first lead a client ever receives is answered, within
  // seconds and with no human involved, in another company's voice. `enabled`
  // defaults to true on the column, so nothing but this argument stops that.
  //
  // It stays seeded rather than removed because the pair of rules is the
  // useful thing to inherit — this one and the "stops on stage change" below,
  // which is its brake. An operator turns it on in Settings → Automation once
  // the templates say what they want to say.
  await ensureRule(
    "New website lead → acknowledge + follow-up",
    codefoxId,
    "deal_created",
    { pipelineSlug: "codefox-services", source: "website" },
    [
      { type: "send_email", templateSlug: "website-ack" },
      { type: "enroll_in_sequence", sequenceSlug: "website-followup" },
    ],
    false,
  );
  await ensureRule(
    "Website follow-up stops on stage change",
    codefoxId,
    "deal_stage_changed",
    { pipelineSlug: "codefox-services" },
    [{ type: "stop_sequence", reason: "stage_changed" }],
  );
  await ensureRule(
    "Deal idle 7 days in Contacted → nudge",
    codefoxId,
    "deal_idle",
    { pipelineSlug: "codefox-services", stageSlug: "contacted", idleDaysAtLeast: 7 },
    [
      { type: "create_task", title: "Nudge: deal idle for 7 days in Contacted", dueInBusinessDays: 1, toOwner: true },
      { type: "notify", message: "Deal idle 7 days in Contacted", audience: "owner" },
    ],
  );
  await ensureRule(
    "SLA first-response overdue → escalate to founders",
    null,
    "task_overdue",
    { slaKind: "first_response" },
    [{ type: "notify", message: "SLA breach: first response overdue", audience: "admins" }],
  );

  for (const source of ["website", "recall", "resend"]) {
    const existing = await db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.source, source))
      .limit(1);
    if (!existing[0]) {
      await db.insert(webhookEndpoints).values({
        id: newId("whe"),
        source,
        description: `${source} inbound webhook`,
      });
    }
  }

  // The first admin. There is no password to set — the row simply pre-assigns
  // the admin role so that whoever signs in with this address lands as an admin
  // instead of being provisioned as a member. Everyone else self-provisions, or
  // is invited (migration 0060) with a role decided up front.
  //
  // `SEED_OWNER_*` keep their names: they are documented in deploy configs and
  // in CI, and renaming an environment variable to match a UI label is churn
  // that breaks other people's setups for no user-visible benefit.
  //
  // There is no fallback address. It used to be founders@codefox.ai, which on
  // any box but Codefox's own made the vendor the only admin of somebody
  // else's CRM, and `??` let a blank `SEED_OWNER_EMAIL=` line through as an
  // admin whose address was the empty string. No address, no admin: the seed
  // says so, and running it again with the variable set creates the row.
  const anyUser = await db.select({ id: users.id }).from(users).limit(1);
  if (anyUser.length === 0) {
    const email = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase();
    if (!email) {
      console.warn(
        "  ! no admin created: SEED_OWNER_EMAIL is not set. Set it to the address of this " +
          "instance's first manager and run the seed again (e.g. SEED_OWNER_EMAIL=you@yourcompany.com npm run db:seed).",
      );
    } else {
      const name = process.env.SEED_OWNER_NAME?.trim() || "Founder";
      await db.insert(users).values({ id: newId("usr"), email, name, role: "admin" });
      console.log(`  + admin user ${email} (sign in with Google to activate)`);
    }
  }

  console.log("Seed complete.");
  await sql.end();
}

main().catch(async (err) => {
  console.error(err);
  await sql.end();
  process.exit(1);
});
