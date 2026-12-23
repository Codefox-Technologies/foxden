/**
 * node --import tsx scripts/suite-drill.ts
 * Needs each product's origin (or CODEFOX_APEX), CODEFOX_AUTH_FEED_SECRET, and for two people
 * SUITE_DRILL_ADA_ID, SUITE_DRILL_BEA_ID, SUITE_DRILL_ADA_CODEFOX_TOKEN and SUITE_DRILL_BEA_CODEFOX_TOKEN.
 * SUITE_DRILL_ARCTIC_MEETING is a private meeting Ada was invited to and Bea was not; SUITE_DRILL_SPACE is
 * optional.
 * Ada is a Library admin. Bea must have no Fennec grant and must not be a Corsac admin. What it makes in
 * Library stays.
 */
import { originFor } from "@codefox/shared/apps/registry.ts";
import { suiteMcpEndpoint } from "@codefox/shared/mcp/connect.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { drillStamp, runSuiteDrill, type McpCall } from "@/lib/suite/drill";
import { makePdf } from "@/lib/test/pdf";

const env = process.env;
const need = (key: string): string | null => (env[key] ?? "").trim() || null;
const origin = (app: AppId, own?: string): string | null => (own ? need(own)?.replace(/\/+$/, "") : null) ?? originFor(app, env);

function gateway(admin: string | null, token: string | null): ((product: "library" | "fennec" | "corsac") => McpCall) | null {
  if (!admin || !token) return null;
  const url = suiteMcpEndpoint(admin);
  let session: string | null = null;
  let id = 0;
  const post = async (method: string, params: unknown) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    session = res.headers.get("mcp-session-id") ?? session;
    const text = await res.text();
    if (!res.ok) throw new Error(`${url} answered ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as { result?: { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown; isError?: boolean }; error?: { message: string } };
  };
  let ready: Promise<unknown> | null = null;
  return (product) => async (tool, args) => {
    try {
      ready ??= post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "library-suite-drill", version: "1" } });
      await ready;
      const answer = await post("tools/call", { name: `${product}_${tool}`, arguments: args });
      if (answer.error) return { isError: true, data: null, text: answer.error.message };
      const text = (answer.result?.content ?? []).map((c) => c.text ?? "").join("\n");
      let data = answer.result?.structuredContent ?? null;
      if (data === null) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      return { isError: answer.result?.isError === true, data, text };
    } catch (e) {
      return { isError: true, data: null, text: e instanceof Error ? e.message : String(e) };
    }
  };
}

async function main(): Promise<void> {
  const library = origin("library", "LIBRARY_ORIGIN") ?? need("BASE_URL");
  const admin = origin("management", "CODEFOX_AUTH_ORIGIN");
  const adaGateway = gateway(admin, need("SUITE_DRILL_ADA_CODEFOX_TOKEN"));
  const beaGateway = gateway(admin, need("SUITE_DRILL_BEA_CODEFOX_TOKEN"));
  const ada = need("SUITE_DRILL_ADA_ID");
  const bea = need("SUITE_DRILL_BEA_ID");
  const missing = [
    !library && "LIBRARY_ORIGIN (or BASE_URL)",
    !admin && "CODEFOX_AUTH_ORIGIN (or CODEFOX_APEX)",
    admin && !adaGateway && "SUITE_DRILL_ADA_CODEFOX_TOKEN",
    admin && !beaGateway && "SUITE_DRILL_BEA_CODEFOX_TOKEN",
    !ada && "SUITE_DRILL_ADA_ID",
    !bea && "SUITE_DRILL_BEA_ID",
  ].filter(Boolean);
  if (missing.length) {
    console.log(`\x1b[31mFAIL\x1b[0m  Library: not configured: set ${missing.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  const feedSecret = need("CODEFOX_AUTH_FEED_SECRET");
  const stamp = drillStamp();
  console.log(`The suite drill, run ${stamp}, against Library at ${library}\n`);
  const r = await runSuiteDrill(
    {
      stamp,
      library: { ada: adaGateway!("library"), bea: beaGateway!("library"), ...(need("SUITE_DRILL_SPACE") ? { space: need("SUITE_DRILL_SPACE")! } : {}) },
      fennec: adaGateway!("fennec"),
      corsac: adaGateway!("corsac"),
      arcticMeeting: need("SUITE_DRILL_ARCTIC_MEETING"),
      admin: admin && feedSecret ? { origin: admin, feedSecret } : null,
      origins: {
        ...(origin("fennec", "FENNEC_ORIGIN") ? { fennec: origin("fennec", "FENNEC_ORIGIN")! } : {}),
        ...(origin("recall", "RECALL_ORIGIN") ? { recall: origin("recall", "RECALL_ORIGIN")! } : {}),
        ...(origin("corsac", "CORSAC_ORIGIN") ? { corsac: origin("corsac", "CORSAC_ORIGIN")! } : {}),
      },
      people: { ada: ada!, bea: bea! },
      pdf: makePdf([`Suite drill ${stamp}`, "A document for Library's suite drill. It is deleted when the drill ends."]),
    },
    (l) => console.log(`${l.ok ? "\x1b[32mok\x1b[0m  " : "\x1b[31mFAIL\x1b[0m"}  ${l.step}: ${l.detail}`),
  );
  const failed = r.lines.filter((l) => !l.ok).length;
  console.log(failed ? `\n${failed} of ${r.lines.length} not passed.` : `\nAll ${r.lines.length} passed.`);
  if (!r.ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`\x1b[31mFAIL\x1b[0m  ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
