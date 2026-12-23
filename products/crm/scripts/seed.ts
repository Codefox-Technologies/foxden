/**
 * Seeds Codefox's own instance: brand, pipeline, templates and settings (seed-instance-values.ts), and the
 * first admin from SEED_OWNER_* when no user exists. Safe to run again.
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
      // As migration 0197 writes on every won stage before it.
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

  // The deal pipeline starts at Qualified Opportunity: a lead is worked in the leads bucket until it
  // converts.
  await ensurePipeline(codefoxId, "codefox-services", "Codefox Services", 0, [
    // The rules read each stage's role; the names match the partner portal's words (migration 0137).
    { name: "Qualified", slug: "qualified-opportunity", pulseHandoffTrigger: true, probability: 5, role: "qualified", showsOwnName: false },
    { name: "Scoping / Audit", slug: "scoping-audit", probability: 10, role: "scoping" },
    { name: "POC", slug: "poc", probability: 15, role: "trial" },
    { name: "Proposal & Commercials", slug: "proposal-commercials", probability: 20, role: "proposal", showsOwnName: false },
    { name: "Negotiation / Decision", slug: "negotiation-decision", probability: 30, role: "negotiation", showsOwnName: false },
    { name: "Closed Won", slug: "closed-won", isWon: true, probability: 100, showsOwnName: false },
    { name: "Closed Lost", slug: "closed-lost", isLost: true, probability: 0, showsOwnName: false },
  ]);

  // Codefox's own settings; migrations 0138, 0149 and 0160 write the same on a running instance. Written
  // once: a value set since is the instance's. The lead sources are offered, not enforced, until an admin
  // saves them.
  await db
    .insert(appSettings)
    .values([
      { key: "partner_commission_pool_pct", value: INSTANCE_SETTINGS.partnerCommissionPoolPct },
      { key: "partner_terms_note", value: INSTANCE_SETTINGS.partnerTermsNote },
      // Three ways, two when the head of sales brought the partner (migration 0201).
      { key: "partner_pool_split", value: "partner_owner_and_head_of_sales" },
      // Ready with a mobile and a work email (migration 0212).
      { key: "prospect_ready_when", value: "both" },
      { key: "portal_step_words", value: "discovery_held=Discovery held" },
      { key: "currencies", value: "USD,AED" },
      { key: "default_pipeline", value: "codefox-services" },
      // Every channel but a CSV import gets the reply task and the pop-up (migration 0147).
      { key: "reply_task_sources", value: "website,outbound,referral,manual" },
      { key: "new_lead_alert_sources", value: "website,outbound,referral,manual" },
      { key: "partner_lead_alerts", value: "everyone" },
      { key: "expected_commission_pct", value: INSTANCE_SETTINGS.expectedCommissionPct },
      { key: "report_tabs_off", value: "meetings,overview,leads" },
      { key: "default_dashboard", value: "sales_cycle" },
      // Each opportunity's quotes are numbered from 1 (migration 0198).
      { key: "quote_numbering", value: "per_opportunity" },
      // How Codefox's outbound agent's Slack posts begin (migration 0199).
      { key: "outbound_agent_post_formats", value: "SDR ·;SDR readout;Pre-sit page" },
    ])
    .onConflictDoNothing();
  // Where each band starts, which LinkedIn capture and Lusha map a headcount by (migration 0202).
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
  // A lead converts only once its discovery meeting has sat, as migration 0145 writes.
  await db.execute(
    dsql`UPDATE option_list_items SET converts = (role = 'meeting_held') WHERE list = 'lead_stage'`,
  );
  // Both meeting stages are worked on the Opportunities board, as migration 0196 writes.
  await db.execute(
    dsql`UPDATE option_list_items SET on_board = (role IN ('meeting_booked', 'meeting_held')) WHERE list = 'lead_stage'`,
  );
  // As migration 0170 writes them: negotiation fills in the commercial discussion.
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
  // As migration 0171 writes them: the SOW closes the deal.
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

  // The only seeded rule that writes to somebody outside the company, so it ships switched off: its template
  // is Codefox's own, and on a fresh install it would answer the first lead in another company's voice.
  // `enabled` defaults to true on the column, so only this argument stops it.
  // Keep the name: `ensureRule` goes by it, so a new one would seed a second rule.
  await ensureRule(
    "New website lead → acknowledge + follow-up",
    codefoxId,
    "deal_created",
    { pipelineSlug: "codefox-services", source: "website" },
    [{ type: "send_email", templateSlug: "website-ack" }],
    false,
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

  // The first admin, by address only: whoever signs in with it lands as an admin. No fallback address: that
  // would make the vendor the admin of somebody else's CRM. No address, no admin; run the seed again once it
  // is set.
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
