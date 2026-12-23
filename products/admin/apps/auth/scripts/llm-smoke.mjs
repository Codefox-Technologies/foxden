#!/usr/bin/env node
/**
 * Signed smoke test for `POST /api/llm/complete` against a live Admin.
 * **`--confirm` spends real money**: one real completion and one `llm_usage` row. A bare run refuses.
 * `--auth-only` is free: a correctly signed body with an unknown contract version, which the route refuses
 * with `contract_version_mismatch` after the signature check and before limits, so that answer means the
 * signature verified. It cannot see `app_disabled` or a spent ceiling. It never prints the body, the secret or
 * the signature.
 * Plain Node cannot import `@codefox/shared` (it ships .ts source), so the signing below is a copy of
 * `signedGatewayPayload` and `signBody` (`contracts/hmac.ts`): change them together.
 * Usage: CODEFOX_ADMIN_ORIGIN=https://admin.example.com CODEFOX_APP=<app> CODEFOX_FEED_SECRET=<its feed
 * secret>
 * node scripts/llm-smoke.mjs --confirm
 * Inside a product's container, so its feed secret never leaves it:
 * docker exec -i -e CODEFOX_APP=<app> <container> sh -c
 * 'CODEFOX_ADMIN_ORIGIN="$CODEFOX_AUTH_ORIGIN" CODEFOX_FEED_SECRET="$CODEFOX_AUTH_FEED_SECRET"
 * exec node --input-type=module - --auth-only' < scripts/llm-smoke.mjs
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

// A copy of AI_GATEWAY_CONTRACT_VERSION in @codefox/shared/ai/core.ts: change both.
const AI_GATEWAY_CONTRACT_VERSION = 1;

const requestId = `smoke-${randomUUID()}`;
// `v: 99` is refused once the signature verifies, so this body never reaches limits, routing or a provider.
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
  // Only a code-shaped `error` is printed, never a proxy's HTML page or other text.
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
