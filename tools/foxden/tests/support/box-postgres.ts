/**
 * Runs a plan's env step the way `init` does, over an in-memory box, and returns the `.env` it wrote.
 */
import type { ExecContext, Plan } from "../../src/commands/init/plan.ts";
import type { Manifest } from "../../src/manifest/schema.ts";

export async function planApplyOps(plan: Plan, ctx: ExecContext, manifest: Manifest): Promise<string> {
  await plan.steps.find((s) => s.id === "env-seed")!.execute(ctx);
  return (await ctx.read(`${manifest.installDir}/.env`)) ?? "";
}
