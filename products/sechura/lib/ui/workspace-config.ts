import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { proposeChanges } from "@/lib/changesets/proposals";
import { listCalendars, type CalendarView } from "@/lib/cfg/read";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { readWorkspaceSettings, type WorkspaceSettings } from "@/lib/core/workspace/settings";
import { withReadSnapshot } from "@/lib/db/tx";
import { applyMine, friendly, proposedOf, type InPlaceResult } from "./configure";
import type { UiState } from "./run";

/**
 * ONE change set, applied at once when the person holds every authority it needs, proposed otherwise. Only
 * the workspace's settings, its working hours (the default calendar), its folders, where a board stands in
 * the rail, and an archived board coming back may come this way.
 */
const WORKSPACE_OPS = new Set(["update_workspace", "create_folder", "update_folder", "archive_folder", "restore_folder", "create_calendar", "update_calendar", "restore_board"]);
/** update_board only for the rail: its folder and its place. */
const RAIL_PROPS = new Set(["folder", "position"]);

export function checkWorkspaceScope(ops: unknown[]): void {
  ops.forEach((raw, i) => {
    const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const kind = typeof o.op === "string" ? o.op : "";
    const set = o.set && typeof o.set === "object" ? Object.keys(o.set as object) : [];
    const ok = WORKSPACE_OPS.has(kind) || (kind === "update_board" && set.length > 0 && set.every((k) => RAIL_PROPS.has(k)));
    if (!ok) throw new DomainError("validation", "That change isn't about the workspace.", { issues: [{ path: ["operations", i], code: "out_of_scope", message: "That change isn't about the workspace." }] });
  });
}

export async function configureWorkspace(actor: Actor, input: { operations: unknown[]; summary?: string }): Promise<UiState<InPlaceResult>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    if (!input.operations.length) throw new DomainError("validation", "Nothing to change.");
    checkWorkspaceScope(input.operations);
    const p = await proposeChanges(actor, { summary: input.summary?.slice(0, 2000), operations: input.operations });
    if (!p.youCan.approve) return { ok: true, data: proposedOf(p) };
    return { ok: true, data: await applyMine(actor, p) };
  } catch (e) {
    return friendly(e);
  }
}

export interface WorkspacePage {
  settings: WorkspaceSettings;
  /** The default first (working hours are the default's); empty for someone who can't see configuration. */
  calendars: CalendarView[];
  /** A member of the organisation, in the app. */
  canPropose: boolean;
  /** A UI label only: the change sets decide. */
  instant: boolean;
}

export async function loadWorkspacePage(actor: Actor): Promise<WorkspacePage> {
  return withReadSnapshot(async (tx) => {
    const caps = capabilitiesOf(actor);
    const canPropose = actor.channel === "ui" && caps.has("config.propose");
    let calendars: CalendarView[] = [];
    if (canPropose) {
      try { calendars = await listCalendars(tx, actor); } catch (e) { if (!isDomainError(e) || e.code !== "forbidden") throw e; }
    }
    return {
      settings: await readWorkspaceSettings(tx, actor.principal.workspaceId),
      calendars, canPropose,
      instant: canPropose && caps.has("config.approve"),
    };
  });
}
