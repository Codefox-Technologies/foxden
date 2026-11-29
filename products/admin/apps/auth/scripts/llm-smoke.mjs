#!/usr/bin/env node
/**
 * Signed smoke test for `POST /api/llm/complete` — sends ONE real completion
 * request against a live codefox-admin deployment, using the same HMAC scheme
 * the gateway itself verifies (`${timestamp}.${app}.${path}.${rawBody}`,
 * sha256 hex over that domain-separated string, `x-codefox-signature`).
 *
 * This is the deploy step between "the endpoint is live" and "a product's
 * first request exercises it" (see the deploy-order note in ../AGENTS.md):
 * one visible `llm_usage` row on `/usage`, produced deliberately, before
 * anything else calls this route.
 *
 * **It spends real money against a live Anthropic key.** `--confirm` is
 * required; a bare run refuses with a reminder instead of charging the
 * account by accident.
 *
 * `--auth-only` is the free one: it proves an app's origin, app id and feed
 * secret without a provider call or an `llm_usage` row. It sends a correctly
 * signed body with an unknown contract version (`v: 99`), which the route
 * refuses with `400 contract_version_mismatch` AFTER the signature check and
 * BEFORE limits, routing and `beginUsage` — so that answer means "the signature
 * verified", and any other answer names what did not (`bad_signature`,
 * `no_feed_secret`, `unknown_app`, `stale_request`, ...). It prints the status,
 * the error code and a one-word verdict, nothing else — never the body, the
 * secret or the signature. Because it stops before limits, it cannot see
 * `app_disabled` or a spent ceiling; only a real call can.
 *
 * Deliberately does NOT import `@codefox/shared` — this runs as plain Node
 * (house style, like `scripts/db-migrate.mjs`), no bundler, no ts-node, and
 * the shared package ships buildless `.ts` source with no compiled output a
 * bare `node` invocation could `import`. The `${timestamp}.${app}.${path}.${body}`
 * + sha256 hex construction below is copied from `signedGatewayPayload`/
 * `signBody` (`@codefox/shared/contracts/hmac.ts`) — if either changes
 * shape, update this alongside it.
 *
 * Usage:
 *   CODEFOX_ADMIN_ORIGIN=https://admin.example.com \
 *   CODEFOX_APP=recall \
 *   CODEFOX_FEED_SECRET=<that app's FEED_SECRET_RECALL/FENNEC value> \
 *   node scripts/llm-smoke.mjs --confirm
 *
 * Free authentication check, from inside a product's own container so its feed
 * secret is expanded there and never leaves it (the product's container holds
 * it as CODEFOX_AUTH_FEED_SECRET, and Admin's origin as CODEFOX_AUTH_ORIGIN):
 *   docker exec -i -e CODEFOX_APP=<app> <container> sh -c \
 *     'CODEFOX_ADMIN_ORIGIN="$CODEFOX_AUTH_ORIGIN" CODEFOX_FEED_SECRET="$CODEFOX_AUTH_FEED_SECRET" \
 *      exec node --input-type=module - --auth-only' < scripts/llm-smoke.mjs
 */
import { createHmac, randomUUID } from "node:crypto";

const args = process.argv.slice(2);
// Wins over --confirm: asking for the free check never spends.
const authOnly = args.includes("--auth-only");
if (!authOnly && !args.includes("--confirm")) {
  console.error(
    "This sends one real completion request to a live Anthropic-backed " +
      "endpoint and spends real money. Re-run with --confirm to proceed.",
  );
  process.exit(1);
}

const origin = process.env.CODEFOX_ADMIN_ORIGIN;
const app = process.env.CODEFOX_APP;
const secret = process.env.CODEFOX_FEED_SECRET;

if (!origin || !app || !secret) {
  console.error(
    "Required env vars: CODEFOX_ADMIN_ORIGIN (e.g. https://admin.example.com), " +
      "CODEFOX_APP (recall|fennec|corsac|pampas|communications), CODEFOX_FEED_SECRET (that app's feed secret).",
  );
  process.exit(1);
}

// Mirrors AI_GATEWAY_CONTRACT_VERSION in @codefox/shared/ai/core.ts. Copied
// rather than imported for the reason in the module doc above — bump this
// alongside that constant if the wire contract's version ever changes.
const AI_GATEWAY_CONTRACT_VERSION = 1;

const requestId = `smoke-${randomUUID()}`;
// `v: 99` is refused as contract_version_mismatch once the signature verifies —
// and would be a bad_body even if a later version made it valid, so this body
// cannot reach limits, routing or a provider either way.
const body = authOnly
  ? { v: 99 }
  : {
      v: AI_GATEWAY_CONTRACT_VERSION,
      system:
        "You are a deploy smoke test for the codefox-admin LLM gateway. Reply " +
        "with exactly one short sentence confirming you received this.",
      user: "Say hello, and name your best guess at which model you are.",
      maxTokens: 128,
      tier: "fast",
      requestId,
    };

const rawBody = JSON.stringify(body);
const timestamp = Math.floor(Date.now() / 1000).toString();
const path = "/api/llm/complete";
const signature =
  "sha256=" +
  createHmac("sha256", secret)
    .update(`${timestamp}.${app}.${path}.${rawBody}`, "utf8")
    .digest("hex");

const url = `${origin.replace(/\/+$/, "")}${path}`;
const request = {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-codefox-app": app,
    "x-codefox-timestamp": timestamp,
    "x-codefox-signature": signature,
  },
  body: rawBody,
};

if (authOnly) {
  const refusal = await fetch(url, request).catch(() => null);
  // Only a code-shaped `error` is ever printed — a proxy's HTML error page or
  // anything else unexpected comes out as "-", never as text.
  const code = refusal
    ? await refusal
        .json()
        .then((json) => (typeof json?.error === "string" && /^[\w.:-]{1,64}$/.test(json.error) ? json.error : "-"))
        .catch(() => "-")
    : "-";
  const known = ["bad_signature", "no_feed_secret", "unknown_app", "bad_timestamp", "stale_request"];
  const verdict = !refusal
    ? "unreachable"
    : code === "contract_version_mismatch"
      ? "authenticated"
      : known.includes(code)
        ? code
        : "unexpected";
  console.log(`status=${refusal?.status ?? "-"} code=${code} verdict=${verdict}`);
  process.exit(verdict === "authenticated" ? 0 : 1);
}

console.log(`Sending one signed completion request to ${url} as app=${app} ...`);

const response = await fetch(url, request);

const responseText = await response.text();

if (!response.ok) {
  console.error(`Gateway refused: ${response.status} ${responseText}`);
  process.exit(1);
}

let parsed;
try {
  parsed = JSON.parse(responseText);
} catch {
  console.error(`Gateway returned a 2xx with an unparsable body: ${responseText}`);
  process.exit(1);
}

console.log("Success:");
console.log(`  text:  ${parsed.text}`);
console.log(`  model: ${parsed.model}`);
console.log(`  usage: ${JSON.stringify(parsed.usage)}`);
console.log("");
console.log(`Confirm one new row on ${origin.replace(/\/+$/, "")}/usage with requestId ${requestId}.`);
