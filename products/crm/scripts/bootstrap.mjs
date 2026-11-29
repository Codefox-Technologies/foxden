/**
 * The first start of a self-hosted Fennec (FNC-95).
 *
 * A fresh install used to run the migrations and nothing else. No screen can
 * create a brand or a pipeline, so no lead could be made, and the only thing
 * that wrote those rows, `scripts/seed.ts`, writes Codefox's own brand, voice
 * and rules. This writes the neutral minimum instead: the organisation, a
 * Sales pipeline, the rebook template, the SLA escalation and the dropdown
 * lists.
 *
 * It runs from `node scripts/db-migrate.mjs --bootstrap` (the compose migrate
 * one-shot, after every migration, and `npm run db:bootstrap`) and writes only
 * on a database with no brand. Nothing but this and Codefox's seed inserts
 * brands, and every pipeline needs one, so no brand means nobody set this
 * instance up. Anywhere else it reads one row and says so.
 *
 * Plain JavaScript that imports no app code, for db-migrate.mjs's reason: the
 * one-shot has DATABASE_URL and SEED_ORG_NAME and no APP_SECRET, which
 * everything under src/ needs as soon as it loads (src/db/client → env()).
 *
 * No admin is made here. The first admin is granted at sign-in
 * (`findOrCreateSsoUser`: SEED_OWNER_EMAIL, while no admin exists), so nobody
 * holds the role before signing in and a corrected address still works.
 */
import { randomBytes } from "node:crypto";

export const NOTHING_TO_DO = "Existing instance: nothing to do.";

// ponytail: same shape as src/common/ids.ts; that file is TS and this runs under plain node
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const newId = (prefix) =>
  `${prefix}_${Date.now().toString(32).padStart(9, "0")}${Array.from(randomBytes(12), (b) => ALPHABET[b % 32]).join("")}`;

// The slugs are production's and have to stay: migrations 0029 (these weights),
// 0079/0080 (the NDA and SOW paper), 0083 (propose won) and 0084 key their
// shipped rows on them, and so does the partner portal's ladder
// (src/modules/portal/ladder.ts). 0084's kickoff rule is the one of those that
// is live without Corsac: every won deal raises a kickoff task for delivery.
// The names are the instance's to change. The weights are written here because
// 0029 ran before any stage existed. No Pulse trigger: `createDeal` demands an
// owner and a company at one even where Pulse is not configured.
const STAGES = [
  { name: "Qualified", slug: "qualified-opportunity", probability: 30, isWon: false, isLost: false, role: "qualified" },
  { name: "Proposal", slug: "proposal-commercials", probability: 60, isWon: false, isLost: false, role: "proposal" },
  { name: "Negotiation", slug: "negotiation-decision", probability: 80, isWon: false, isLost: false, role: "negotiation" },
  { name: "Won", slug: "closed-won", probability: 100, isWon: true, isLost: false, role: null },
  { name: "Lost", slug: "closed-lost", probability: 0, isWon: false, isLost: true, role: null },
];

// The other copy is scripts/seed.ts's, for Codefox's own instance;
// tests/integration/first-install.test.ts fails when the subject or body drift apart.
const P = (text) => `<p style="margin:0 0 16px 0;">${text}</p>`;
// The name an admin reads in Settings → Templates. Codefox's seed calls it
// "Rebook the discovery", its own word for the first meeting; the slug stays,
// since the rebook action looks the template up by it.
const REBOOK_NAME = "Rebook the meeting";
const REBOOK_SUBJECT = "Finding another time: {{brandName}}";
const REBOOK_BODY =
  P("Hi {{firstName}},") +
  P("We had a call in the diary and it looks like it did not go ahead. Entirely fine, these things move.") +
  P("Would another time suit you better? Send me a couple of windows that work in your week and I will put something in.") +
  P("Best regards,<br/>{{senderName}}");

// The agreements a deal's stage drafts (DEAL-01): an NDA once it is
// qualified, then a SOW, which closes the deal once signed. Data on this
// instance like its stages, edited with "Edit list…" on a deal's paper panel;
// a pipeline added later copies them (`copyPaperKinds`). Running instances
// got the same two from migration 0171.
const PAPER_KINDS = [
  { key: "nda", label: "NDA", position: 1, role: null },
  { key: "sow", label: "SOW", position: 2, role: "closes" },
];
// Migrations 0079 and 0080 key the agreement rules on this pipeline's slugs.
// A new instance reads the stage's role instead, so a pipeline made later
// drafts too; a running instance keeps its slugs and what they already do.
const PAPER_RULE_ROLES = [
  ["rul_paper_nda_at_qualified", { stageRole: "qualified" }],
  ["rul_paper_nda_moved_to_qualified", { toStageRole: "qualified" }],
  ["rul_paper_sow_at_proposal", { stageRole: "proposal" }],
  ["rul_paper_sow_moved_to_proposal", { toStageRole: "proposal" }],
];

const SLA_RULE = "SLA first-response overdue → notify managers";
// Migration 0084 names its kickoff rule in one team's words on every database;
// a new instance reads a plain one. An existing instance keeps whatever its
// admin has (the name is theirs to edit), since this never runs there.
const KICKOFF_RULE = "Kickoff task when won";

/** A fresh install's word for each lead stage, by the key the stage keeps. */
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

// Company size as plain headcount bands, with the labels people read. The
// code's fallback bands are the ones Lusha's headcount mapping lands on.
const COMPANY_SIZES = [
  ["1_10", "1-10"],
  ["11_50", "11-50"],
  ["51_200", "51-200"],
  ["201_500", "201-500"],
  ["501_1000", "501-1,000"],
  ["1001_plus", "1,001+"],
];

// Options migration 0136 seeds on every database that are one team's process
// rather than the product's (Corwin): archived here, so the pickers leave
// them out and an admin can bring one back from "Edit list…".
const ARCHIVED_OPTIONS = [
  ["call_outcome", "no_next_step_ghosted"],
  ["disqualify_reason", "no_show_twice"],
  ["disqualify_reason", "no_decision_access"],
  ["disqualify_reason", "no_urgency"],
];

// The addresses a sign-in domain may not be, as the app reads them
// (`NON_PROVISIONABLE_DOMAINS`, packages/shared/src/tenancy/domains.ts, which is
// TS). tests/integration/first-install.test.ts fails when the two drift apart.
export const PUBLIC_MAIL_DOMAINS = [
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net",
  "mail.com", "zoho.com", "yandex.com", "yandex.ru", "qq.com", "163.com", "126.com", "naver.com", "hey.com",
  "fastmail.com", "tutanota.com", "tuta.io", "hushmail.com", "duck.com", "mailinator.com", "guerrillamail.com",
  "10minutemail.com", "yopmail.com", "sharklasers.com", "temp-mail.org", "trashmail.com",
];

/**
 * What a NEW instance starts with so that it works with the rest of the suite
 * by itself (product owner: "I want the default to be automatic
 * across the suite so that everything feels seamlessly connected").
 *
 * Each is this instance's own stored setting, exactly as a manager's save on
 * Settings → Options leaves it, and a manager switches each off there. Nothing
 * here is the registry's fallback (src/modules/settings/registry.ts): an
 * instance that exists has no row for these and reads what it always read.
 *
 * - The calendar and recorded meetings move a lead's stage, from this moment
 *   (`calendar_lead_status` with its floor, as switching it on stamps one).
 *   Nobody reads more. It moves nothing until a calendar or Arctic is connected.
 * - Where Vulpes Library is connected (the pair's secret, Library's address and
 *   a sign-in domain, the three `libraryPairIssue` asks for): client documents
 *   live in Library, where everyone who can open a client's space reads that
 *   client's documents, and a copy of each new version is filed there should
 *   documents be brought back here. Not connected, neither is written, so
 *   documents stay here and nothing is sent.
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
  if (library) rows.push(["client_documents_in", "library"], ["file_documents_in_library", "true"]);
  return { rows, library };
}

/**
 * Set up an empty database, or say there is nothing to do.
 *
 * @param {import("postgres").Sql} sql
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<string[]>} the lines to log
 */
export async function bootstrapFirstInstall(sql, env) {
  let empty = false;
  try {
    return await sql.begin(async (tx) => {
      // Two one-shots at once (`compose run migrate` during an `up -d`) must
      // not both find the table empty.
      await tx`SELECT pg_advisory_xact_lock(hashtext('fennec-first-install'))`;
      empty = (await tx`SELECT 1 FROM brands LIMIT 1`).length === 0;
      return empty ? await setUp(tx, env) : [NOTHING_TO_DO];
    });
  } catch (err) {
    // This runs before app, worker and mcp on every deploy, and a failed
    // one-shot keeps all three down. So on an instance that is already set up,
    // or one it could not even read, it never fails the start. On an empty
    // database it does: nothing works there without these rows anyway.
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
  // tx.json, not JSON.stringify(…)::jsonb: postgres.js encodes a string bound
  // to a jsonb column once more, which stored a JSON *string* holding the rule
  // (smoke test). Drizzle parsed it back, raw SQL did not.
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
  // In the registry's stored form (modules/settings/registry.ts). Saved here,
  // so the lead sources are a closed list from the start; 0 is no partner
  // commission pool and a blank condition states the referral period alone.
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
  // The lead stages in neutral words (the configuration plan
  // Decision 2). Migration 0143 wrote the words the code shipped with, which
  // are Codefox's ("Discovery booked", "Discovery sat"); the keys stay.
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
    `  + agreements ${PAPER_KINDS.map((k) => k.label).join(" and ")}, drafted by stage role (a template is picked in Settings → Options)`,
    "  + lead sources, company sizes, USD as the currency, and no partner commission pool or terms condition",
    `  + lead stages ${NEUTRAL_STAGE_WORDS.map(([, label]) => label).join(", ")}`,
    "  + meetings move a lead's stage from now on, once a calendar or Arctic is connected (Settings → Options switches it off)",
    automatic.library
      ? "  + client documents live in Vulpes Library, read there by everyone who can open the client's space (Settings → Options brings them back here)"
      : "  - client documents stay here: Vulpes Library is not connected (LIBRARY_FENNEC_SECRET, LIBRARY_ORIGIN and a sign-in domain)",
    `  - archived ${ARCHIVED_OPTIONS.map(([, key]) => key).join(", ")} (one team's options; Edit list… brings one back)`,
    "  ! outbound mail has no sender yet: set one in Settings → Workspace.",
    "  The first sign-in as SEED_OWNER_EMAIL becomes this instance's admin.",
  ];
}
