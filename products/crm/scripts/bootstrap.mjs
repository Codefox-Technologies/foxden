/**
 * The first start of a self-hosted Fennec: writes the neutral minimum (organisation, Sales pipeline,
 * templates, dropdown lists), and only on a database with no brand.
 * Run by `node scripts/db-migrate.mjs --bootstrap` in the compose migrate one-shot.
 * Plain JavaScript that imports no app code: the one-shot has no APP_SECRET, which everything under src/
 * needs to load.
 * No admin is made here: the first is granted at sign-in (`findOrCreateSsoUser`), so a corrected
 * SEED_OWNER_EMAIL still works.
 */
import { randomBytes } from "node:crypto";

export const NOTHING_TO_DO = "Existing instance: nothing to do.";

// Same shape as src/common/ids.ts, which is TS; this runs under plain node.
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const newId = (prefix) =>
  `${prefix}_${Date.now().toString(32).padStart(9, "0")}${Array.from(randomBytes(12), (b) => ALPHABET[b % 32]).join("")}`;

// The slugs must stay: migrations 0029, 0079, 0080, 0083 and 0084 and src/modules/portal/ladder.ts key on
// them. The names are the instance's to change. The weights are here because 0029 ran before any stage
// existed. No Pulse trigger: `createDeal` demands an owner and a company at one even where Pulse is not
// configured.
const STAGES = [
  { name: "Qualified", slug: "qualified-opportunity", probability: 30, isWon: false, isLost: false, role: "qualified" },
  { name: "Proposal", slug: "proposal-commercials", probability: 60, isWon: false, isLost: false, role: "proposal" },
  { name: "Negotiation", slug: "negotiation-decision", probability: 80, isWon: false, isLost: false, role: "negotiation" },
  { name: "Won", slug: "closed-won", probability: 100, isWon: true, isLost: false, role: null },
  { name: "Lost", slug: "closed-lost", probability: 0, isWon: false, isLost: true, role: null },
];

// Must match the copy in scripts/seed.ts.
const P = (text) => `<p style="margin:0 0 16px 0;">${text}</p>`;
// The rebook action finds the template by its slug, so only the name differs from scripts/seed.ts.
const REBOOK_NAME = "Rebook the meeting";
const REBOOK_SUBJECT = "Finding another time: {{brandName}}";
const REBOOK_BODY =
  P("Hi {{firstName}},") +
  P("We had a call in the diary and it looks like it did not go ahead. Entirely fine, these things move.") +
  P("Would another time suit you better? Send me a couple of windows that work in your week and I will put something in.") +
  P("Best regards,<br/>{{senderName}}");

// The agreements a deal's stage drafts: an NDA once qualified, then a SOW, which closes the deal once
// signed. A pipeline added later copies them (`copyPaperKinds`). Running instances got the same two from
// migration 0171.
const PAPER_KINDS = [
  { key: "nda", label: "NDA", position: 1, role: null },
  { key: "sow", label: "SOW", position: 2, role: "closes" },
];
// Migrations 0079 and 0080 key the agreement rules on this pipeline's slugs. A new instance reads the
// stage's role instead, so a pipeline made later drafts too.
const PAPER_RULE_ROLES = [
  ["rul_paper_nda_at_qualified", { stageRole: "qualified" }],
  ["rul_paper_nda_moved_to_qualified", { toStageRole: "qualified" }],
  ["rul_paper_sow_at_proposal", { stageRole: "proposal" }],
  ["rul_paper_sow_moved_to_proposal", { toStageRole: "proposal" }],
];

const SLA_RULE = "SLA first-response overdue → notify managers";
// A plain name for the kickoff rule migration 0084 writes in one team's words.
const KICKOFF_RULE = "Kickoff task when won";

const NEUTRAL_STAGE_WORDS = [
  ["new", "New"],
  ["outreach_attempted", "Attempted"],
  ["contacted", "Contacted"],
  ["discovery_booked", "Meeting booked"],
  ["discovery_completed", "Meeting held"],
  ["converted", "Converted"],
  ["nurture", "Nurture"],
  ["disqualified", "Disqualified"],
];

// The bands Lusha's headcount mapping lands on.
const COMPANY_SIZES = [
  ["1_10", "1-10"],
  ["11_50", "11-50"],
  ["51_200", "51-200"],
  ["201_500", "201-500"],
  ["501_1000", "501-1,000"],
  ["1001_plus", "1,001+"],
];

// Options migration 0136 seeds that are one team's process: archived here, so pickers leave them out and
// an admin can bring one back.
const ARCHIVED_OPTIONS = [
  ["call_outcome", "no_next_step_ghosted"],
  ["disqualify_reason", "no_show_twice"],
  ["disqualify_reason", "no_decision_access"],
  ["disqualify_reason", "no_urgency"],
];

// Must match `NON_PROVISIONABLE_DOMAINS` (packages/shared/src/tenancy/domains.ts, which is TS).
export const PUBLIC_MAIL_DOMAINS = [
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net",
  "mail.com", "zoho.com", "yandex.com", "yandex.ru", "qq.com", "163.com", "126.com", "naver.com", "hey.com",
  "fastmail.com", "tutanota.com", "tuta.io", "hushmail.com", "duck.com", "mailinator.com", "guerrillamail.com",
  "10minutemail.com", "yopmail.com", "sharklasers.com", "temp-mail.org", "trashmail.com",
];

/**
 * What a NEW instance starts with so it works with the rest of the suite by itself; a manager switches
 * each off on Settings. Not the registry's fallback (src/modules/settings/registry.ts): an existing
 * instance has no row for these and keeps what it had.
 * With Library connected (the three things `libraryPairIssue` asks for), client documents live there,
 * readable by everyone who can open the client's space. That follows the connection, not a setting; the
 * row here only records that there are no earlier companies to announce (`settleDocumentsHome`).
 *
 * @param {Record<string, string | undefined>} env
 * @param {Date} [now]
 * @returns {{ rows: [string, string][], library: boolean }}
 */
export function automaticSettings(env, now = new Date()) {
  const set = (key) => Boolean((env[key] ?? "").trim());
  const domain = (env.ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .find((d) => d && !PUBLIC_MAIL_DOMAINS.includes(d));
  const library = set("LIBRARY_FENNEC_SECRET") && set("LIBRARY_ORIGIN") && Boolean(domain);
  /** @type {[string, string][]} */
  const rows = [
    ["calendar_lead_status", "true"],
    ["calendar_lead_status_from", now.toISOString()],
  ];
  if (library) rows.push(["client_documents_in", "library"]);
  return { rows, library };
}

/**
 * @param {import("postgres").Sql} sql
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<string[]>} the lines to log
 */
export async function bootstrapFirstInstall(sql, env) {
  let empty = false;
  try {
    return await sql.begin(async (tx) => {
      // Two one-shots at once must not both find the table empty.
      await tx`SELECT pg_advisory_xact_lock(hashtext('fennec-first-install'))`;
      empty = (await tx`SELECT 1 FROM brands LIMIT 1`).length === 0;
      return empty ? await setUp(tx, env) : [NOTHING_TO_DO];
    });
  } catch (err) {
    // This runs before the app on every deploy, and a failed one-shot keeps it down. So it only fails on an
    // empty database, where nothing works without these rows.
    if (empty) throw err;
    return [`! first-start check skipped: ${err instanceof Error ? err.message : String(err)}`];
  }
}

/**
 * @param {import("postgres").TransactionSql} tx
 * @param {Record<string, string | undefined>} env
 */
async function setUp(tx, env) {
  const given = (env.SEED_ORG_NAME ?? "").trim();
  const name = given || "My company";
  // A brand's slug never changes, so it comes from a real name, else "main".
  const slug = given.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "main";
  const brandId = newId("brd");
  const pipelineId = newId("pip");

  // Sender fields stay NULL so the From name follows a rename of the brand.
  await tx`INSERT INTO brands (id, slug, name) VALUES (${brandId}, ${slug}, ${name})`;
  await tx`
    INSERT INTO pipelines (id, brand_id, name, slug, position)
    VALUES (${pipelineId}, ${brandId}, 'Sales', 'sales', 0)`;
  for (const [position, s] of STAGES.entries()) {
    await tx`
      INSERT INTO pipeline_stages (id, pipeline_id, name, slug, position, probability, is_won, is_lost, role)
      VALUES (${newId("stg")}, ${pipelineId}, ${s.name}, ${s.slug}, ${position}, ${s.probability}, ${s.isWon}, ${s.isLost}, ${s.role})`;
  }
  await tx`
    INSERT INTO email_templates (id, brand_id, language, slug, name, subject, body_html)
    VALUES (${newId("tpl")}, ${brandId}, 'en', 'discovery-rebook', ${REBOOK_NAME}, ${REBOOK_SUBJECT}, ${REBOOK_BODY})`;
  // tx.json, not JSON.stringify(...)::jsonb: postgres.js encodes a string bound to a jsonb column once more,
  // which stores a JSON string instead of the rule.
  await tx`
    INSERT INTO automation_rules (id, name, trigger, conditions, actions)
    VALUES (${newId("rul")}, ${SLA_RULE}, 'task_overdue',
            ${tx.json({ slaKind: "first_response" })},
            ${tx.json([{ type: "notify", message: "SLA breach: first response overdue", audience: "admins" }])})`;
  await tx`UPDATE automation_rules SET name = ${KICKOFF_RULE}, updated_at = now() WHERE id = 'rul_won_kickoff_task'`;
  for (const k of PAPER_KINDS) {
    await tx`
      INSERT INTO option_list_items (list, key, label, position, role)
      VALUES (${`paper_kind:${pipelineId}`}, ${k.key}, ${k.label}, ${k.position}, ${k.role})
      ON CONFLICT (list, key) DO NOTHING`;
  }
  for (const [id, conditions] of PAPER_RULE_ROLES) {
    await tx`UPDATE automation_rules SET conditions = ${tx.json(conditions)}, updated_at = now() WHERE id = ${id}`;
  }
  // In the registry's stored form (modules/settings/registry.ts). Lead sources are saved so they are a
  // closed list from the start; 0 is no partner commission pool.
  await tx`
    INSERT INTO app_settings (key, value) VALUES
      ('lead_sources', 'website,referral,linkedin,event,outbound,other'),
      ('company_sizes', ${COMPANY_SIZES.map(([value]) => value).join(",")}),
      ('currencies', 'USD'),
      ('default_currency', 'USD'),
      ('partner_commission_pool_pct', '0'),
      ('partner_terms_note', '')
    ON CONFLICT (key) DO NOTHING`;
  const automatic = automaticSettings(env);
  for (const [key, value] of automatic.rows) {
    await tx`INSERT INTO app_settings (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO NOTHING`;
  }
  // Migration 0143 wrote one team's words for the lead stages. The keys stay.
  for (const [key, label] of NEUTRAL_STAGE_WORDS) {
    await tx`UPDATE option_list_items SET label = ${label}, updated_at = now() WHERE list = 'lead_stage' AND key = ${key}`;
  }
  for (const [value, label] of COMPANY_SIZES) {
    await tx`
      INSERT INTO picklist_options (list, value, label) VALUES ('company_size', ${value}, ${label})
      ON CONFLICT (list, value) DO NOTHING`;
  }
  for (const [list, key] of ARCHIVED_OPTIONS) {
    await tx`UPDATE option_list_items SET active = false, updated_at = now() WHERE list = ${list} AND key = ${key}`;
  }

  return [
    "First start: setting this instance up.",
    `  + organisation ${name}${given ? "" : " (SEED_ORG_NAME was blank; rename it in Settings → Workspace)"}`,
    `  + pipeline Sales (${STAGES.map((s) => s.name).join(", ")})`,
    "  + email template discovery-rebook",
    `  + rule ${SLA_RULE}`,
    `  ~ rule ${KICKOFF_RULE} (renamed from the migration's wording)`,
    `  + agreements ${PAPER_KINDS.map((k) => k.label).join(" and ")}, drafted by stage role (a template is picked in Settings → Integrations)`,
    "  + lead sources, company sizes, USD as the currency, and no partner commission pool or terms condition",
    `  + lead stages ${NEUTRAL_STAGE_WORDS.map(([, label]) => label).join(", ")}`,
    "  + meetings move a lead's stage from now on, once a calendar or Arctic is connected (Settings → Pipelines switches it off)",
    automatic.library
      ? "  + client documents live in Vulpes Library, read there by everyone who can open the client's space (Settings → Integrations brings them back here)"
      : "  - client documents stay here: Vulpes Library is not connected (LIBRARY_FENNEC_SECRET, LIBRARY_ORIGIN and a sign-in domain)",
    `  - archived ${ARCHIVED_OPTIONS.map(([, key]) => key).join(", ")} (one team's options; Edit list… brings one back)`,
    "  ! outbound mail has no sender yet: set one in Settings → Workspace.",
    "  The first sign-in as SEED_OWNER_EMAIL becomes this instance's admin.",
  ];
}
