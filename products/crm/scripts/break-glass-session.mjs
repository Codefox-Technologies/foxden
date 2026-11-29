#!/usr/bin/env node
/**
 * Break-glass sign-in for when the sign-in provider is unavailable.
 *
 * A broken provider — wrong redirect URI, rotated secret, revoked consent
 * screen, Workspace policy change — locks out everyone who has not set a
 * password, with no in-app way back. This mints a session directly against
 * the database and prints the cookie to paste into a browser.
 *
 * It also lets in the first admin of an instance nobody can sign in to yet
 * (FNC-95). While the instance has no active admin and no account holds the
 * address, `SEED_OWNER_EMAIL` is created as the admin first: the grant
 * `findOrCreateSsoUser` makes at that address's first sign-in. Any other
 * address without an account is refused, as before.
 *
 * It grants nothing that DATABASE_URL + APP_SECRET don't already grant: both
 * are required, and anyone holding them can read every row anyway. It just
 * saves you from hand-crafting an HMAC under pressure.
 *
 * Usage, on the box (/opt/codefox-crm is where foxden installs Fennec):
 *   cd /opt/codefox-crm
 *   docker compose -f docker-compose.deploy.yml exec -T app \
 *     node scripts/break-glass-session.mjs you@example.com
 *
 * Then in the browser, on this instance's own address (the APP_ORIGIN it
 * prints), set the printed cookie via DevTools → Application → Cookies.
 * Session lasts 30 days; revoke early with
 *   DELETE FROM auth_sessions WHERE id = '<printed id>';
 */
import { createHmac, randomBytes } from "node:crypto";
import postgres from "postgres";
import { z } from "zod/v3";

const email = process.argv[2]?.trim().toLowerCase();
const { DATABASE_URL, APP_SECRET } = process.env;

if (!email || !DATABASE_URL || !APP_SECRET) {
  console.error(
    "Usage: DATABASE_URL=... APP_SECRET=... node scripts/break-glass-session.mjs <email>",
  );
  process.exit(1);
}

// Mirrors common/crypto.ts — one key per purpose, derived from APP_SECRET.
const purposeKey = (purpose) =>
  createHmac("sha256", APP_SECRET).update(`codefox-crm:${purpose}`).digest();
const hashToken = (token) =>
  createHmac("sha256", purposeKey("session")).update(token).digest("hex");

const sql = postgres(DATABASE_URL);

/**
 * Make `email` the first admin, with the audit line `findOrCreateSsoUser`
 * writes, and return its row; otherwise write nothing and return undefined.
 * Only for SEED_OWNER_EMAIL as src/config/env.ts reads it (trimmed,
 * lower-cased, nobody unless it is an address), and only while no active admin
 * exists and no row of any kind holds the address, so an agent's is never
 * taken over. Under the membership lock, as there, so a sign-in at the same
 * moment cannot make a second first admin.
 */
async function createFirstOwner() {
  const owner = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase();
  if (email !== owner || !z.string().email().safeParse(owner).success) return undefined;
  const made = await sql.begin(async (tx) => {
    // ponytail: MEMBERSHIP_LOCK_KEY in src/modules/auth/members.ts; that file is TS and this runs under plain node
    await tx`SELECT pg_advisory_xact_lock(601774318)`;
    const [taken] = await tx`
      SELECT 1 FROM users WHERE email = ${email} OR (role = 'admin' AND disabled_at IS NULL) LIMIT 1
    `;
    if (taken) return undefined;
    const id = `usr_${randomBytes(12).toString("hex")}`;
    const [row] = await tx`
      INSERT INTO users (id, email, name, role) VALUES (${id}, ${email}, ${email.split("@")[0]}, 'admin')
      RETURNING id, email, role, disabled_at
    `;
    await tx`
      INSERT INTO audit_events (id, actor_user_id, action, entity_type, entity_id, after)
      VALUES (${`aud_${randomBytes(12).toString("hex")}`}, ${id}, 'user.provisioned', 'user', ${id},
              ${tx.json({ email, role: "admin", via: "break_glass", invited: false, firstOwner: true })})
    `;
    // A first admin by any door ends the password setup link (scripts/setup-link.mjs).
    await tx`DELETE FROM setup_tokens`;
    return row;
  });
  if (made) console.log(`\nNo admin yet: ${email} (SEED_OWNER_EMAIL) is now this instance's first manager.`);
  return made;
}

try {
  let [user] = await sql`
    SELECT id, email, role, kind, disabled_at FROM users WHERE email = ${email} LIMIT 1
  `;
  if (!user) user = await createFirstOwner();
  if (!user) {
    console.error(`No user with email ${email}.`);
    console.error("Existing users:");
    for (const u of await sql`SELECT email, role FROM users ORDER BY created_at`) {
      console.error(`  ${u.email} (${u.role})`);
    }
    process.exit(1);
  }
  // Every sign-in refuses an agent (password and SSO alike); this must not be
  // the one way to give it a browser session, with its role.
  if (user.kind === "agent") {
    console.error(`${email} is an agent account: agents never sign in to the browser, they use their MCP key.`);
    process.exit(1);
  }
  if (user.disabled_at) {
    console.error(`User ${email} is disabled. Re-enable before issuing a session:`);
    console.error(`  UPDATE users SET disabled_at = NULL WHERE id = '${user.id}';`);
    process.exit(1);
  }

  const token = randomBytes(32).toString("base64url");
  const id = `ses_${randomBytes(12).toString("hex")}`;
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  await sql`
    INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, ip, user_agent)
    VALUES (${id}, ${user.id}, ${hashToken(token)}, ${expiresAt}, NULL, 'break-glass')
  `;

  console.log(`\nSession issued for ${user.email} (${user.role}), expires ${expiresAt.toISOString()}`);
  console.log(`Session id: ${id}\n`);
  // APP_ORIGIN is in the app container's environment; run from a checkout
  // (local dev), it may not be exported, so the sentence says what to look up.
  console.log(`Set this cookie on ${process.env.APP_ORIGIN || "this instance's own address (its APP_ORIGIN)"} —`);
  console.log(`  name:  crm_session`);
  console.log(`  value: ${token}\n`);
  console.log(`Revoke when done:  DELETE FROM auth_sessions WHERE id = '${id}';\n`);
} finally {
  await sql.end();
}
