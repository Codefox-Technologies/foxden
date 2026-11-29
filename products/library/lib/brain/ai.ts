/**
 * The brain's one door to the model (B1). It is Library's own door (lib/ai/client.ts) and nothing
 * Library-specific beside it: Foxden Admin's gateway as app `library` by tier while Admin is connected, or off
 * without it (AGENTS.md's AI rule). What it adds is the run's rules:
 *
 * - **Only a payload** built by lib/brain/context.ts: the pages read again as the identity, through the same guard
 *   shares and rooms use. No other file under lib/brain reaches the client.
 * - **The identity is named on every call** (`externalUserId`), so Admin's usage rows say who asked.
 * - **Short, structured work.** Through Admin's gateway a call asks for low thinking effort unless its task names
 *   another (`effort`; the gardener's catch-up asks medium), and Admin passes it on only to a model that takes it: a
 *   model that thinks spends its output ceiling on thinking before it writes, and most of the brain's tasks need
 *   little. Each call waits as long as its ceiling can take to write (Admin's own patience), so Library never gives up
 *   first. Both are lib/ai/complete.ts's, which Ask shares.
 * - **Capped per run:** each call is a step (lib/brain/runs.ts), refused past the run's cap.
 * - **A cut-off or empty answer is asked once more**, with twice the ceiling, as a further step of the run (so never
 *   past its cap). Cut off or empty again, the run stops.
 * - **Admin's limit stops the run, once.** Admin answers 429 when Library's calls or spend for the day or month are
 *   used up; the run stops, records `limited`, and is never retried inside the run. Any other failure stops it as
 *   `unavailable`.
 * - **The cause is kept.** Every failed call is recorded with the tokens the gateway said it took, where it said, and
 *   why it failed (`ai_failure`, 0075: cut-off, empty, wrong-shape, refused, limited, unreachable), and logged as one
 *   line with its code. Library keeps no budget and no price.
 * - **With AI off**, nothing is called: `available` is false and `offWords` says so, in the box's own words.
 */
import { llmClient, type LibraryCompletion } from "@/lib/ai/client";
import { completeAskingAgain } from "@/lib/ai/complete";
import { AI_OFF } from "@/lib/ai/mode";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import type { BrainPayload } from "./context";
import { nextStep, recordCall, RunStopped, type Run } from "./runs";

/** The shape a reply is asked for (a JSON schema), as Library's door takes it. */
export type BrainSchema = NonNullable<LibraryCompletion["schema"]>;
/** How hard the model thinks, asked of Admin's gateway only (lib/ai/complete.ts): low unless a task names another. */
export type BrainEffort = NonNullable<LibraryCompletion["effort"]>;

export interface BrainModel {
  available: boolean;
  /** What to say while AI is off; null while it is on. */
  offWords: string | null;
  /** One call: a step of the run (two, when it is asked again), recorded with what the gateway said it took. Throws `RunStopped` on the cap or a failure. */
  complete(payload: BrainPayload, opts?: { schema?: BrainSchema; effort?: BrainEffort }): Promise<string>;
}

export interface ModelDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
}

export function brainModel(db: DbOrTx, run: Run, deps: ModelDeps = {}): BrainModel {
  const e = deps.env ?? env();
  // Named for the run's identity, the agent the brain acts as: Admin meters and logs it as that agent.
  const client = llmClient({ id: run.actorId }, { env: e, fetchImpl: deps.fetchImpl });
  return {
    available: client.configured,
    offWords: client.configured ? null : AI_OFF,
    async complete(payload, opts = {}) {
      if (!client.configured) throw new RunStopped("ai-off");
      const done = await completeAskingAgain(
        client,
        { tier: payload.tier, system: payload.system, user: payload.user, maxTokens: payload.maxTokens, ...(opts.schema ? { schema: opts.schema } : {}), ...(opts.effort ? { effort: opts.effort } : {}) },
        { label: `[brain] ${run.capability} run ${run.id}`, before: () => nextStep(db, run), after: (usage, failure) => recordCall(db, run, usage, failure) },
      );
      if (!done.ok) throw new RunStopped(done.failure === "limited" ? "limited" : "unavailable", done.failure);
      return done.answer.text;
    },
  };
}
