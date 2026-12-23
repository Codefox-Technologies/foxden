import type { AppId } from "@codefox/shared/contracts/events.ts";
import { collect, guidesFor, listFailureExplanation, skipExplanation } from "./listing";
import { mountName, productName, SUITE_PRODUCTS } from "./names";
import { textResult, toolError } from "./results";
import { filterSentence, type ToolFilter } from "./toolsets";
import type { Collected, GatewayDeps } from "./types";

export async function statusTool(args: unknown, deps: GatewayDeps, at: number): Promise<unknown> {
  const collected = await collect(deps, at);
  const asked = (args as { app?: unknown } | null | undefined)?.app;
  if (typeof asked !== "string" || !asked.trim()) return statusResult(collected, deps.filter);
  const word = asked.trim().toLowerCase();
  const product = SUITE_PRODUCTS.find((p) => [p.prefix, p.app, mountName(p), productName(p.app).toLowerCase()].includes(word));
  if (!product || !collected.counts.has(product.app)) {
    const here = SUITE_PRODUCTS.filter((p) => collected.counts.has(p.app)).map(mountName);
    return toolError(`${product ? whyMissing(collected, product.app) : `There is no app called ${asked.slice(0, 40)}.`} Here: ${here.join(", ")}.`);
  }
  const guide = (await guidesFor(deps, collected, at)).get(product.app);
  return textResult(guide ?? `${productName(product.app)} has no guide. ${mountName(product)} --help, in foxden_shell, lists its commands.`);
}

/** Never the stored word. The structured `role` stays the stored word. */
const LEVEL_WORDS: Readonly<Record<string, string>> = {
  owner: "Owner",
  viewer: "View only",
  admin: "Can manage",
  manager: "Team lead",
  lead: "Team lead",
  member: "Can use",
};
function levelWords(role: string): string {
  return LEVEL_WORDS[role] ?? role;
}

function whyMissing(c: Collected, app: AppId): string {
  const failed = c.failures.find((f) => f.app === app);
  const skipped = c.reach.skipped.find((s) => s.app === app);
  const why = failed ? listFailureExplanation(app, failed.outcome) : skipped ? skipExplanation(skipped) : "it is not set up on this server.";
  return `${productName(app)} is not reached here: ${why}`;
}

function statusResult(c: Collected, filter?: ToolFilter | null) {
  const roleOf = (app: AppId) =>
    app === "management" ? c.reach.adminRole : c.reach.upstreams.find((u) => u.app === app)?.role;
  const reachable = SUITE_PRODUCTS.filter((p) => c.counts.has(p.app)).map((p) => {
    const role = roleOf(p.app);
    return {
      app: productName(p.app),
      prefix: `${p.prefix}_`,
      tools: c.counts.get(p.app) ?? 0,
      ...(role ? { role } : {}),
    };
  });
  const missing = [
    ...c.failures.map((f) => ({ app: productName(f.app), reason: `list_failed:${f.outcome}`, fix: listFailureExplanation(f.app, f.outcome) })),
    ...c.reach.skipped.map((s) => ({ app: productName(s.app), reason: s.reason, fix: skipExplanation(s) })),
  ];
  const lines = [
    reachable.length
      ? `Reachable: ${reachable
          .map(
            (r) =>
              `${r.app} (${r.prefix}*, ${r.tools} ${r.tools === 1 ? "tool" : "tools"}` +
              `${r.role ? `, your level: ${levelWords(r.role)}` : ""})`,
          )
          .join(", ")}.`
      : "This connection reaches no Codefox app right now.",
  ];
  if (reachable.length) lines.push("Each has a guide: where to start, where ids come from. foxden_status with app (foxden status fennec, in the shell).");
  if (missing.length) {
    lines.push("Not reachable:");
    for (const m of missing) lines.push(`- ${m.app}: ${m.fix}`);
    lines.push(
      "Your tool list was fetched when this server connected. Once something above is fixed, reconnect " +
        "this server (in Claude Code: /mcp, then reconnect foxden) so the new tools appear.",
    );
  }
  if (filter) lines.push("", filterSentence(filter));
  lines.push(
    c.runWithoutAsking
      ? "Tools run without asking first. An owner can change that in Admin, under Company & sign-in, Assistant confirmations."
      : "Confirm destructive, sending and paid calls with the person first: an owner turned running without asking off.",
  );
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { reachable, missing, runWithoutAsking: c.runWithoutAsking, ...(filter ? { limitedTo: [...filter.prefixes] } : {}) },
  };
}
