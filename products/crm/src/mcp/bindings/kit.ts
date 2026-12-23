import { ToolInputError } from "../errors";
import { parseBusinessInstant } from "@/common/business-days";
import { features } from "@/config/env";
import { StageGoneError } from "@/modules/pipelines/service";
import { DOCUMENT_OPTION_LISTS, PARTNER_OPTION_LISTS, type OptionListName } from "@/modules/settings/option-lists";
import type { Role } from "@codefox/shared/access";

/** Resolved once per request by `buildWriteLayer`. */
export interface WriteCaller {
  caller: { userId: string; role: string };
  actorUserId: string;
  isAdmin: boolean;
  /** Refuses a member's key with "Admins only" before running `run`. */
  adminOnly: <T>(run: () => Promise<T>) => Promise<T>;
  callerRole: Role;
  me: { id: string; role: Role };
  /** An admin's, or a manager's. */
  team: () => Promise<boolean>;
  /** The one asked for when the caller sees the team, else the caller. */
  whose: (ownerId: string | undefined) => Promise<string | undefined>;
}

export function documentsOn(): void {
  if (!features.module("documents")) throw new ToolInputError("The documents module is switched off on this instance.");
}

/** A list that goes with a module answers only while it is on. */
export function listModuleOn(list: string): void {
  if ((DOCUMENT_OPTION_LISTS as readonly string[]).includes(list)) documentsOn();
  if ((PARTNER_OPTION_LISTS as readonly string[]).includes(list) && !features.module("partners")) {
    throw new ToolInputError("The partners module is switched off on this instance.");
  }
}

export const listShown = (list: OptionListName) =>
  (features.module("documents") || !DOCUMENT_OPTION_LISTS.includes(list)) &&
  (features.module("partners") || !PARTNER_OPTION_LISTS.includes(list));

/**
 * An offset is honoured, a time without one is the business clock's, and a bare date is that business day.
 * Refused in words rather than stored as an Invalid Date.
 */
export function filterBound(input: string, bound: "start" | "end"): Date {
  // Refused rather than dropped: an agent that asked for September and got rows of all time would report
  // them as September's.
  const at = parseBusinessInstant(input, bound);
  if (!at) throw new ToolInputError(`"${input}" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.`);
  return at;
}

/**
 * move_stage and remove_stage take a slug an agent typed, which may never have existed, so the refusal
 * names what was sent and where the real ones are listed.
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
