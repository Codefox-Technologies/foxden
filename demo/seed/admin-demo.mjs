// Demo only. Mounted into Admin's builder image as scripts/demo-seed.mjs and run with
// `node` after the migrations (see demo/compose.yml).
//
// Makes the demo's people in Codefox Admin, so that ONE MCP connection, the `foxden` gateway,
// reaches Fennec, Corsac, Pampas, Culpeo, Arctic, Library and Cape as an agent with its own name:
//
// - The demo person (Tamsin Reed, Larkmoor's sales lead, or DEMO_NAME; the address stays DEMO_EMAIL), who
//   signs in to the browser: the home organisation's (Larkmoor) owner, with
//   `management:owner` and an `admin` grant in each product, each grant linked to that product's own
//   user id. Each product made that user as it started; the ids are read from each product's database,
//   which sits on the same throwaway Postgres, and nothing is matched by email anywhere else.
// - Their two colleagues, the same people the product seeds name: Ruth Calder, the account manager who takes
//   Cape's calls and Culpeo's conversations, and Jonah Pell, the operations lead whose agent suggests changes in
//   Library. Each holds a `member` grant in every product, linked to the product's user where one exists.
// - Your agent, an agent identity owned by the demo person, made the way a
//   console owner makes one: Add agent, a `member` grant in each product, and the signed member
//   invitation, which each product answers by creating the agent's own user (`created`) and Admin links.
//   The published gateway key scripts/demo.sh prints is Your agent's, so everything the reader's agent
//   does is recorded under that name, in each app and in Admin's Agent activity.
//
// Grants, links and the agent go through Admin's own services, so the access feed and the audit log
// carry them. Larkmoor's brand (its colour, paper size and support address; there is no logo file to use) is
// set on Company once, so a connected product wears it. Then the console's way in: Admin has no password, so the demo person signs in with a
// published, re-armed sign-in link, the kind its mailed-link door sends (scripts/demo.sh prints it).
// Idempotent: a second run finds every row and changes nothing but the link, which it arms again (and a
// demo seeded before the agent existed has its key moved from the person to the agent).
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

// The `@/` and `@codefox/shared` mappings, for plain Node: the same hook as
// scripts/import-from-products.mjs, which this file sits beside in the image.
const APP_SRC = new URL("../src/", import.meta.url);
const SHARED_SRC = new URL("../../../packages/shared/src/", import.meta.url);
const HAS_EXTENSION = /\.(ts|mjs|cjs|js|json)$/;
// The peers next.config.mjs pins to Admin's own copies: shared code must build its schemas with
// Admin's zod, not the copy installed for packages/shared's own tests.
const PINNED = /^(zod|next-auth|file-type)(\/|$)/;

function resolveSourceUrl(url) {
  const href = url.href;
  const candidates = HAS_EXTENSION.test(href) ? [href] : [`${href}.ts`, `${href}/index.ts`, `${href}.js`, `${href}/index.js`];
  for (const candidate of candidates) if (existsSync(fileURLToPath(candidate))) return candidate;
  throw new Error(`cannot resolve ${href} (tried ${candidates.join(", ")})`);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) return { url: resolveSourceUrl(new URL(specifier.slice(2), APP_SRC)), shortCircuit: true };
    if (specifier.startsWith("@codefox/shared/")) {
      return { url: resolveSourceUrl(new URL(specifier.slice("@codefox/shared/".length), SHARED_SRC)), shortCircuit: true };
    }
    if (PINNED.test(specifier) && context.parentURL?.startsWith(SHARED_SRC.href)) {
      return nextResolve(specifier, { ...context, parentURL: import.meta.url });
    }
    if (specifier.startsWith(".") && context.parentURL) {
      try {
        return nextResolve(specifier, context);
      } catch {
        return { url: resolveSourceUrl(new URL(specifier, context.parentURL)), shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
const agentEmail = process.env.DEMO_AGENT_EMAIL?.trim().toLowerCase();
const orgName = process.env.ORG_NAME?.trim();
const key = process.env.DEMO_GATEWAY_KEY;
const consoleToken = process.env.DEMO_CONSOLE_TOKEN;
if (!email || !agentEmail || !orgName || !key?.startsWith("cfs_") || !consoleToken) {
  throw new Error("DEMO_EMAIL, DEMO_AGENT_EMAIL, ORG_NAME, DEMO_CONSOLE_TOKEN and a cfs_ DEMO_GATEWAY_KEY are required");
}

// Each product's database, and the app id Admin knows it by.
const PRODUCTS = [
  { app: "fennec", url: process.env.FENNEC_DATABASE_URL },
  { app: "corsac", url: process.env.CORSAC_DATABASE_URL },
  { app: "pampas", url: process.env.PAMPAS_DATABASE_URL },
  { app: "communications", url: process.env.CULPEO_DATABASE_URL },
  { app: "recall", url: process.env.ARCTIC_DATABASE_URL },
  { app: "library", url: process.env.LIBRARY_DATABASE_URL },
  { app: "cape", url: process.env.CAPE_DATABASE_URL },
  ...(process.env.GROWTH_DATABASE_URL ? [{ app: "growth", url: process.env.GROWTH_DATABASE_URL }] : []),
  ...(process.env.SECHURA_DATABASE_URL ? [{ app: "sechura", url: process.env.SECHURA_DATABASE_URL, users: "principal" }] : []),
];

/** The product's own id for the demo person. Each product seeds them as it starts, so wait for it. */
async function productUserId({ app, url, users = "users" }) {
  if (!url) throw new Error(`no database URL for ${app}`);
  const product = postgres(url, { max: 1, onnotice: () => {} });
  try {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const rows = await product`select id::text as id from ${product(users)} where lower(email) = ${email} limit 1`.catch(() => []);
      if (rows[0]) return rows[0].id;
      if (attempt === 0) console.log(`  waiting for ${app} to create ${email}...`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    throw new Error(`${app} never created ${email}`);
  } finally {
    await product.end({ timeout: 5 });
  }
}

/** The demo person's name, the same in every app's seed. */
const VISITOR = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

/** Larkmoor's two colleagues, named the same in Cape, Culpeo, Library, Arctic and Pampas. */
const COLLEAGUES = [
  { email: "ruth@example.com", name: "Ruth Calder" },
  { email: "jonah@example.com", name: "Jonah Pell" },
];

/** Larkmoor's brand, as the owner would set it on Company: set once, never over a choice made since. */
const BRAND = { accent: "#2f5d50", paper: "Letter", supportEmail: "support@larkmoor-supply.example" };

/** The agent's name, as every app records it. */
const AGENT_NAME = "Your agent";

/** What an invitation outcome means for the seed: done, worth asking again (the app is still starting), or a fault. */
function invitationVerdict(outcome) {
  if (outcome.status === "linked" || outcome.status === "already_linked") return "done";
  // Until an app's web server listens there is nothing to connect to (`unreachable`), and a
  // server still compiling a route can answer 404 (`not_supported`) or a 5xx.
  if (outcome.status === "unreachable" || outcome.status === "not_supported") return "retry";
  if (outcome.status === "failed" && /^HTTP 5\d\d$/.test(outcome.detail ?? "")) return "retry";
  return "fault";
}

const { eq } = await import("drizzle-orm");
const { hashToken } = await import("../src/common/crypto.ts");
const { newId } = await import("../src/common/ids.ts");
const { db, sql } = await import("../src/db/client.ts");
const { emailLoginTokens, identities, mcpApiKeys } = await import("../src/db/schema/index.ts");
const { writeAudit } = await import("../src/modules/audit/service.ts");
const { AGENT_ROLE, grantApp, hasLiveGrant, linkAppIdentity } = await import("../src/modules/grants/service.ts");
const { createAgentIdentity, findByEmail, setIdentityName } = await import("../src/modules/identities/service.ts");
const { getOrgBrand, saveOrgBrand } = await import("../src/modules/brand/service.ts");
const { ensureHomeOrg, updateOrg } = await import("../src/modules/orgs/service.ts");
const { describeInvitation, inviteIntoProduct } = await import("../src/modules/provision/service.ts");

/**
 * Your agent, made as a console owner makes one (People, Add agent), owned by the demo person, then
 * granted `member` in each product and invited there: the product creates the agent's user and Admin
 * links it. Each product's web server may still be starting, so an unanswered invitation is sent again.
 */
async function ensureAgent(person) {
  // DEMO_AGENT_EMAIL is `agentEmailSuggestion`'s shape (your-agent@agents.<home domain>), on no sign-in domain,
  // which createAgentIdentity requires. Arctic's EXPLICIT_ORG_DOMAINS and Culpeo's inbox grant name it too.
  let agent = await findByEmail(db, agentEmail);
  if (!agent) {
    agent = await createAgentIdentity(db, { name: AGENT_NAME, email: agentEmail, ownerIdentityId: person.id, actorIdentityId: person.id });
    console.log(`  + agent ${AGENT_NAME} <${agentEmail}>`);
  }
  if (agent.kind !== "agent") throw new Error(`${agentEmail} is a person, not ${AGENT_NAME}`);

  for (const { app } of PRODUCTS) {
    if (!(await hasLiveGrant(db, agent.id, app))) {
      await grantApp(db, { identityId: agent.id, app, role: AGENT_ROLE, actorIdentityId: person.id });
      console.log(`  + ${AGENT_NAME}: ${app}:${AGENT_ROLE}`);
    }
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await inviteIntoProduct(db, agent.id, app);
      const verdict = invitationVerdict(outcome);
      if (verdict === "done") {
        if (outcome.status === "linked") console.log(`  + ${AGENT_NAME} linked in ${app}`);
        break;
      }
      if (verdict === "fault" || attempt >= 200) throw new Error(`${app}: ${describeInvitation(outcome)}`);
      if (attempt === 0) console.log(`  waiting for ${app} to answer ${AGENT_NAME}'s invitation...`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  return agent;
}

/** A product's own id for someone, if it has made them yet: a colleague is linked when it has, never waited for. */
async function productUserIdNow({ url, users = "users" }, address) {
  if (!url) return null;
  const product = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await product`select id::text as id from ${product(users)} where lower(email) = ${address} limit 1`.catch(() => []);
    return rows[0]?.id ?? null;
  } finally {
    await product.end({ timeout: 5 });
  }
}

/** The demo person's colleagues, written as the person is (none has signed in), each a member of every product. */
async function ensureColleagues(org, person) {
  for (const colleague of COLLEAGUES) {
    const inserted = await db
      .insert(identities)
      .values({ id: newId("idn"), email: colleague.email, name: colleague.name, orgId: org.id })
      .onConflictDoNothing()
      .returning({ id: identities.id });
    const [row] = await db.select().from(identities).where(eq(identities.email, colleague.email)).limit(1);
    if (inserted[0]) {
      await writeAudit(db, {
        actorIdentityId: person.id,
        action: "identity.provisioned",
        entityType: "identity",
        entityId: row.id,
        after: { email: colleague.email, orgId: org.id, source: "demo seed" },
      });
      console.log(`  + colleague ${colleague.name} <${colleague.email}>`);
    }
    if (row.name !== colleague.name) await setIdentityName(db, row.id, colleague.name, person.id);
    for (const product of PRODUCTS) {
      const externalUserId = await productUserIdNow(product, colleague.email);
      if (externalUserId) await linkAppIdentity(db, { identityId: row.id, app: product.app, externalUserId });
      if (!(await hasLiveGrant(db, row.id, product.app))) {
        await grantApp(db, { identityId: row.id, app: product.app, role: "member", actorIdentityId: person.id });
      }
    }
  }
}

/** The products that queue suite events, by the app id their database is listed under and the name their events carry. */
const EVENT_PRODUCTS = [
  { app: "fennec", product: "fennec" },
  { app: "corsac", product: "corsac" },
  { app: "cape", product: "cape" },
  { app: "recall", product: "arctic" },
];

/**
 * The story's dates on the suite events Admin has already taken. A product seed dates its history after the
 * product may have posted some of it (Fennec's worker posts as the seed runs), and Admin keeps the first copy of
 * an event it is sent, so Home's "This week" and the router would read the seed's clock. Read each event's date
 * back from the product's outbox and correct the copy here. Only a date that differs changes.
 */
async function reconcileEventDates() {
  let changed = 0;
  for (const { app, product: name } of EVENT_PRODUCTS) {
    const url = PRODUCTS.find((p) => p.app === app)?.url;
    if (!url) continue;
    const product = postgres(url, { max: 1, onnotice: () => {} });
    try {
      const rows = await product`select event->>'id' as id, event->>'occurredAt' as at from suite_event_outbox`.catch(() => []);
      for (const { id, at } of rows) {
        if (!id || !at || Number.isNaN(Date.parse(at))) continue;
        const result = await sql`
          update suite_events set occurred_at = ${at}, event = jsonb_set(event, '{occurredAt}', to_jsonb(${at}::text))
          where product = ${name} and event_id = ${id} and occurred_at <> ${at}::timestamptz`;
        changed += result.count ?? 0;
      }
    } finally {
      await product.end({ timeout: 5 });
    }
  }
  if (changed > 0) console.log(`  + ${changed} suite events dated as their products tell the story`);
}

/** Larkmoor's brand on Company, unless one is set already. */
async function ensureBrand(org, person) {
  const brand = await getOrgBrand(db, org.id);
  if (brand.accent || brand.paper || brand.supportEmail || brand.logo) return;
  await saveOrgBrand(db, org.id, { ...BRAND, actorIdentityId: person.id });
  console.log(`  + ${orgName}'s brand (${BRAND.accent}, ${BRAND.paper})`);
}

/**
 * The published gateway key, held by the agent and labelled as a key, never expiring (the minter's
 * choice on the console's form, made here because the line scripts/demo.sh prints must keep working).
 * The digest is mcp-keys' own (`authenticateSuiteKey`), so the gateway finds this row. A demo seeded
 * before the agent existed holds the same key as the person's: it moves to the agent, audited.
 */
async function ensureAgentKey(agent, person) {
  const tokenHash = hashToken(key, "mcp");
  const label = "Demo key";
  const [held] = await db.select().from(mcpApiKeys).where(eq(mcpApiKeys.tokenHash, tokenHash)).limit(1);
  if (held?.identityId === agent.id) return;
  if (held) {
    await db.update(mcpApiKeys).set({ identityId: agent.id, label, expiresAt: null }).where(eq(mcpApiKeys.id, held.id));
    await writeAudit(db, {
      actorIdentityId: person.id,
      action: "mcp_key.reassigned",
      entityType: "mcp_key",
      entityId: held.id,
      before: { identityId: held.identityId, label: held.label },
      after: { identityId: agent.id, label, source: "demo seed" },
    });
    console.log(`  + gateway key moved to ${AGENT_NAME}`);
    return;
  }
  const id = newId("mck");
  const prefix = key.slice(0, 12);
  await db.insert(mcpApiKeys).values({ id, identityId: agent.id, tokenHash, label, prefix, resource: "suite", expiresAt: null });
  await writeAudit(db, {
    actorIdentityId: person.id,
    action: "mcp_key.created",
    entityType: "mcp_key",
    entityId: id,
    after: { identityId: agent.id, label, prefix, resource: "suite", expiresAt: null },
  });
  console.log(`  + gateway key for ${AGENT_NAME}`);
}

async function main() {
  const org = await ensureHomeOrg(db, email.split("@")[1]);
  if (org.name !== orgName) await updateOrg(db, org.id, { name: orgName, actorIdentityId: null });

  // A person who has never signed in: there is no provider subject to bind, so the row is written
  // directly, as the importer writes one.
  const inserted = await db
    .insert(identities)
    .values({ id: newId("idn"), email, name: VISITOR, orgId: org.id })
    .onConflictDoNothing()
    .returning({ id: identities.id });
  const [person] = await db.select().from(identities).where(eq(identities.email, email)).limit(1);
  if (person.orgId !== org.id) throw new Error(`${email} is already in ${person.orgId}, not ${org.id}`);
  if (inserted[0]) {
    await writeAudit(db, {
      actorIdentityId: null,
      action: "identity.provisioned",
      entityType: "identity",
      entityId: person.id,
      after: { email, orgId: org.id, source: "demo seed" },
    });
    console.log(`  + identity ${email}`);
  }
  // A demo seeded before the person had a name keeps its row and takes the name.
  if (person.name !== VISITOR) await setIdentityName(db, person.id, VISITOR, null);

  if (!(await hasLiveGrant(db, person.id, "management"))) {
    await grantApp(db, { identityId: person.id, app: "management", role: "owner", actorIdentityId: null });
    console.log("  + management:owner");
  }
  for (const product of PRODUCTS) {
    const externalUserId = await productUserId(product);
    const { linked } = await linkAppIdentity(db, { identityId: person.id, app: product.app, externalUserId });
    if (linked) console.log(`  + linked ${product.app} user ${externalUserId}`);
    if (!(await hasLiveGrant(db, person.id, product.app))) {
      await grantApp(db, { identityId: person.id, app: product.app, role: "admin", actorIdentityId: null });
      console.log(`  + ${product.app}:admin`);
    }
  }

  await ensureBrand(org, person);

  // After the person's links: Library files an agent beside its owner, by the owner's user id there.
  const agent = await ensureAgent(person);
  // A fixed key, like the password, so a restart keeps the line already printed working.
  await ensureAgentKey(agent, person);
  // Every product's web server has answered the agent, so every product seed is done: the colleagues each one
  // made (Ruth in Fennec and Cape, Jonah in Fennec and Library) are there to link, and the story's dates to read.
  await ensureColleagues(org, person);
  await reconcileEventDates();

  // The console's sign-in link, as the mailed-link door writes one (modules/signin/email.ts), for a week
  // rather than ten minutes. It is single use, so each start arms it again.
  const tokenHash = hashToken(consoleToken, "email_login");
  await db.delete(emailLoginTokens).where(eq(emailLoginTokens.tokenHash, tokenHash));
  await db.insert(emailLoginTokens).values({ id: newId("eml"), email, tokenHash, expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000) });
  console.log("  + console sign-in link armed");
  console.log("  Admin demo data ready");
}

try {
  await main();
} finally {
  await sql.end({ timeout: 5 });
}
