import { ToolInputError } from "../errors";
import { parseBusinessInstant } from "@/common/business-days";
import { features } from "@/config/env";
import { StageGoneError } from "@/modules/pipelines/service";
import { ACQUISITION_OPTION_LISTS, DOCUMENT_OPTION_LISTS, PARTNER_OPTION_LISTS, type OptionListName } from "@/modules/settings/option-lists";
import type { Role } from "@codefox/shared/access";

/**
 * What the write bindings under bindings/ share: the caller they act for, and
 * the module gates and parsing helpers more than one of them asks.
 */

/** Who a binding acts for, resolved once per request by `buildWriteLayer`. */
export interface WriteCaller {
  caller: { userId: string; role: string };
  actorUserId: string;
  isAdmin: boolean;
  /** Refuses a member's key with "Admins only" before running `run`. */
  adminOnly: <T>(run: () => Promise<T>) => Promise<T>;
  callerRole: Role;
  me: { id: string; role: Role };
  /** The team's numbers: an admin's, or a manager's (PLAT-07). */
  team: () => Promise<boolean>;
  /** The owner a report reads: the one asked for when the caller sees the team, else the caller. */
  whose: (ownerId: string | undefined) => Promise<string | undefined>;
}

/** The client record's tools answer only where the documents module is on; their registration is hidden too. */
export function documentsOn(): void {
  if (!features.module("documents")) throw new ToolInputError("The documents module is switched off on this instance.");
}

export function acquisitionOn(): void {
  if (!features.module("acquisition")) throw new ToolInputError("The acquisition module is switched off on this instance.");
}

/** A list that goes with a module (the client record's two, the partners' two, prospecting's dismissal reasons) answers only while it is on. */
export function listModuleOn(list: string): void {
  if ((DOCUMENT_OPTION_LISTS as readonly string[]).includes(list)) documentsOn();
  if ((PARTNER_OPTION_LISTS as readonly string[]).includes(list) && !features.module("partners")) {
    throw new ToolInputError("The partners module is switched off on this instance.");
  }
  if ((ACQUISITION_OPTION_LISTS as readonly string[]).includes(list)) acquisitionOn();
}

/** The lists a module that is off hides. */
export const listShown = (list: OptionListName) =>
  (features.module("documents") || !DOCUMENT_OPTION_LISTS.includes(list)) &&
  (features.module("partners") || !PARTNER_OPTION_LISTS.includes(list)) &&
  (features.module("acquisition") || !ACQUISITION_OPTION_LISTS.includes(list));

/**
 * A task's due time as `create_task` was given it: an offset is honoured, a
 * time without one is the business clock's, and a bare date is close of
 * business that day. Refused in words rather than stored as an Invalid Date.
 */
export function filterBound(input: string, bound: "start" | "end"): Date {
  // Refused rather than dropped: an agent that asked for September and got the
  // newest rows of all time would report them as September's.
  const at = parseBusinessInstant(input, bound);
  if (!at) throw new ToolInputError(`"${input}" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.`);
  return at;
}

/**
 * The service's "That stage no longer exists" refusal is right on Settings →
 * Pipelines, whose ⋯ menu offers only what the page loaded. move_stage and
 * remove_stage take a slug an agent typed, which may never have existed and
 * leaves it no page to reload, so they name what was sent and where the real
 * ones are listed.
 */
export function typedStage(input: { pipeline: string; stageSlug: string }) {
  return (e: unknown): never => {
    if (!(e instanceof StageGoneError)) throw e;
    throw new ToolInputError(
      e.missing === "pipeline"
        ? `No pipeline "${input.pipeline}"; list_pipelines lists every pipeline's id and slug.`
        : `No stage "${input.stageSlug}" in this pipeline; list_pipelines lists its stages' slugs.`,
    );
  };
}
