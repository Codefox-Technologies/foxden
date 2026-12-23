#!/usr/bin/env node
/**
 * Edit one PKCE client in `oauth_clients`. `ensureEstateClients` seeds them and never updates, so changing
 * return addresses or re-enabling a client is this deliberate step.
 * node scripts/provision-oauth-client.mjs --id pampas --app pampas --name "Codefox Forms"
 * --redirect-uri https://forms.example.com/api/auth/codefox/callback [--redirect-uri ...]
 * `--redirect-uri` REPLACES the stored list: include every address that should remain.
 * `--if-registered` (what `foxden domain set` runs) changes only a client that has a row, and leaves a
 * disabled client disabled: a move is no reason to switch a sign-in back on.
 * Changing a client needs `DATABASE_URL` alone and runs in the image, which has no `src/`. Creating one needs
 * `src/`, APP_SECRET and HOME_ORG_ID, so it runs from a checkout.
 * Every change of the list is written to `audit_log` in the same transaction.
 */
import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";

const USAGE = `Usage: node scripts/provision-oauth-client.mjs [options]

  --id <client_id>          Written into the consumer's env verbatim (e.g. pampas)
  --app <app_id>            The aud of every assertion this client obtains
  --name <display name>     Shown in refusals and audits (default: the id)
  --redirect-uri <uri>      Exact callback URI; repeatable, replaces the stored list
  --if-registered           Only change the addresses of a client that is already
                            registered: never create one, never re-enable one
  --help`;

export function parseArgs(argv) {
  const args = { id: null, app: null, name: null, redirectUris: [], ifRegistered: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value`);
      i += 1;
      return next;
    };
    switch (flag) {
      case "--id": args.id = value(); break;
      case "--app": args.app = value(); break;
      case "--name": args.name = value(); break;
      case "--redirect-uri": args.redirectUris.push(value()); break;
      case "--if-registered": args.ifRegistered = true; break;
      case "--help": args.help = true; break;
      default: throw new Error(`unknown flag ${flag}\n${USAGE}`);
    }
  }
  return args;
}

/**
 * The id shape `newId("aud")` mints (`@codefox/shared/ids`): nine base-32 characters of the time, twelve
 * random.
 */
function auditId() {
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  const time = Date.now().toString(32).padStart(9, "0");
  return `aud_${time}${Array.from(randomBytes(12), (b) => alphabet[b % 32]).join("")}`;
}

/**
 * Change a client that is already registered, in one transaction with its audit row.
 *
 * @param {import("postgres").Sql} sql
 * @param {{ id: string, app?: string | null, name?: string | null, redirectUris: string[], ifRegistered?: boolean }} args
 * @returns {Promise<
 *   | { state: "absent" }
 *   | { state: "unchanged", redirectUris: string[], disabled: boolean }
 *   | { state: "updated", before: string[], redirectUris: string[], reenabled: boolean, disabled: boolean }
 * >} `absent` when there is no row (nothing was written)
 */
export async function changeRegisteredClient(sql, args) {
  return sql.begin(async (tx) => {
    const [row] = await tx`
      SELECT app::text AS app, name, redirect_uris, disabled_at
      FROM oauth_clients WHERE id = ${args.id} FOR UPDATE`;
    if (!row) return { state: "absent" };
    // One client, one app: a client asked for under another app's name is a mistake, not an edit.
    if (args.app && args.app !== row.app) {
      throw new Error(`oauth client ${args.id} is registered for the app ${row.app}, not ${args.app}`);
    }
    const before = row.redirect_uris;
    const uris = args.redirectUris.length > 0 ? args.redirectUris : before;
    const urisChanged = uris.length !== before.length || uris.some((uri, i) => uri !== before[i]);
    const name = !args.ifRegistered && args.name ? args.name : row.name;
    const reenable = !args.ifRegistered && row.disabled_at !== null;
    const disabled = row.disabled_at !== null && !reenable;
    if (!urisChanged && name === row.name && !reenable) return { state: "unchanged", redirectUris: before, disabled };
    // Sent as JSON text and turned into text[] by the database, so a driver version's array spelling does not
    // matter. `::text` first: a parameter typed jsonb would be encoded twice.
    await tx`
      UPDATE oauth_clients
      SET name = ${name},
          redirect_uris = ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(uris)}::text::jsonb)),
          disabled_at = CASE WHEN ${reenable} THEN NULL ELSE disabled_at END
      WHERE id = ${args.id}`;
    if (urisChanged) {
      await tx`
        INSERT INTO audit_log (id, actor_identity_id, action, entity_type, entity_id, before, after)
        VALUES (${auditId()}, NULL, 'oauth_client.redirect_uris_changed', 'oauth_client', ${args.id},
                ${JSON.stringify({ redirectUris: before })}::text::jsonb, ${JSON.stringify({ redirectUris: uris })}::text::jsonb)`;
    }
    return { state: "updated", before, redirectUris: uris, reenabled: reenable, disabled };
  });
}

// A new client needs `src/`, which the deployed image does not have, so the mapping is registered only on this
// path.

const APP_SRC = new URL("../src/", import.meta.url);
const SHARED_SRC = new URL("../../../packages/shared/src/", import.meta.url);
const HAS_EXTENSION = /\.(ts|mjs|cjs|js|json)$/;

function resolveSourceUrl(url) {
  const href = url.href;
  const candidates = HAS_EXTENSION.test(href)
    ? [href]
    : [`${href}.ts`, `${href}/index.ts`, `${href}.js`, `${href}/index.js`];
  for (const candidate of candidates) {
    if (existsSync(fileURLToPath(candidate))) return candidate;
  }
  throw new Error(`cannot resolve ${href} (tried ${candidates.join(", ")})`);
}

async function registerSourceAliases() {
  const { registerHooks } = await import("node:module");
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        return { url: resolveSourceUrl(new URL(specifier.slice(2), APP_SRC)), shortCircuit: true };
      }
      if (specifier.startsWith("@codefox/shared/")) {
        const rest = specifier.slice("@codefox/shared/".length);
        return { url: resolveSourceUrl(new URL(rest, SHARED_SRC)), shortCircuit: true };
      }
      if (specifier.startsWith(".") && context.parentURL) {
        try {
          return nextResolve(specifier, context);
        } catch {
          return {
            url: resolveSourceUrl(new URL(specifier, context.parentURL)),
            shortCircuit: true,
          };
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

async function createClient(sql, args) {
  if (!existsSync(fileURLToPath(new URL("common/crypto.ts", APP_SRC)))) {
    throw new Error(
      `oauth client ${args.id} is not registered, and creating one needs this app's source (a checkout). ` +
        "On a server, Admin registers it itself at the product's first sign-in.",
    );
  }
  await registerSourceAliases();
  const source = async () => ({
    ...(await import("@codefox/shared/contracts/events.ts")),
    ...(await import("@/common/crypto")),
  });
  const { appIdSchema, CURRENT_KEY_VERSION, encryptSecret, generateToken } = await source().catch((error) => {
    if (error?.code !== "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") throw error;
    throw new Error("creating a client loads this app's TypeScript source: run it as `node scripts/provision-oauth-client.mjs ...` on Node 26");
  });
  const app = appIdSchema.parse(args.app);
  // The column is NOT NULL but unused: /api/link authenticates with the feed secret.
  const placeholder = encryptSecret(generateToken(), "link", CURRENT_KEY_VERSION);
  await sql`
    INSERT INTO oauth_clients (id, app, name, redirect_uris, link_secret_encrypted, link_key_version)
    VALUES (${args.id}, ${app}, ${args.name ?? args.id},
            ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(args.redirectUris)}::text::jsonb)),
            ${placeholder}, ${CURRENT_KEY_VERSION})`;
  return app;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (!args.id || !args.app) throw new Error(`--id and --app are required\n${USAGE}`);
  if (args.ifRegistered && args.redirectUris.length === 0) throw new Error("--if-registered needs a --redirect-uri");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");

  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const result = await changeRegisteredClient(sql, args);
    if (result.state === "absent" && args.ifRegistered) {
      console.log(`oauth client ${args.id} is not registered yet: Admin registers it from its own environment at the first sign-in`);
    } else if (result.state === "absent") {
      if (args.redirectUris.length === 0) throw new Error("--redirect-uri is required when creating a client");
      const app = await createClient(sql, args);
      console.log(`created oauth client ${args.id} (app: ${app})`);
      for (const uri of args.redirectUris) console.log(`  redirect_uri: ${uri}`);
    } else if (result.state === "unchanged") {
      console.log(`oauth client ${args.id} unchanged (nothing to update)${result.disabled ? "; it is disabled" : ""}`);
    } else {
      console.log(`updated oauth client ${args.id}${result.reenabled ? " (re-enabled)" : ""}${result.disabled ? " (still disabled)" : ""}`);
      for (const uri of result.redirectUris) console.log(`  redirect_uri: ${uri}`);
      for (const uri of result.before.filter((u) => !result.redirectUris.includes(u))) console.log(`  no longer accepted: ${uri}`);
    }
  } finally {
    await sql.end();
  }
}

// Both sides are real paths, so a checkout reached through a symlink still runs.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`provision-oauth-client: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
