import { requireAdmin, requireOwner } from "@/lib/session";
import type { ConsoleSession } from "@/modules/sessions/service";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";

/**
 * The one door every console write goes through. The playground's demo visitor is signed in as a real Owner
 * (the seed made them one) and every visitor shares that one demo, so a write refuses them unless the action
 * says `demoMayUse` out loud. Deny by default: a new action that forgets the option is closed to the demo, and
 * `demo-door.test.ts` fails any server action that reaches `requireOwner` or `requireAdmin` without coming here.
 * The refusal is the `{ error }` every form already renders.
 */
export type ActionGate = { ok: true; admin: ConsoleSession } | { ok: false; refusal: { error: string } };

export interface ActionGateOptions {
  /** True only for an action that reads, or that is safe for the shared demo (it scopes the visitor itself). */
  demoMayUse?: boolean;
}

function gate(admin: ConsoleSession, options: ActionGateOptions): ActionGate {
  if (!options.demoMayUse && isDemoVisitor(admin)) return { ok: false, refusal: { error: DEMO_KEEPS_OFF } };
  return { ok: true, admin };
}

/** An Owner, who is not the demo's visitor unless the action opts in. */
export async function ownerGate(options: ActionGateOptions = {}): Promise<ActionGate> {
  return gate(await requireOwner(), options);
}

/** Anyone who may open the console, who is not the demo's visitor unless the action opts in. */
export async function adminGate(options: ActionGateOptions = {}): Promise<ActionGate> {
  return gate(await requireAdmin(), options);
}
