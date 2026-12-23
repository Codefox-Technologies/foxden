import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { applyProposal, approveProposal, getProposal, proposeChanges, withdrawProposal, type ProposalView } from "@/lib/changesets/proposals";
import type { ProjectTask } from "@/lib/changesets/tasks";
import type { Change } from "@/lib/changesets/model";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { isStorableText } from "@/lib/core/storable";
import type { Id } from "@/lib/core/types";
import { one, rows, withReadSnapshot } from "@/lib/db/tx";
import { newBoardOps, numberPrefix, singularNoun } from "@/lib/ui/board-builder";
import { fieldKey } from "@/lib/ui/keys";

/**
 * A board and its tasks in one change set. Made at once by whoever may create boards, who then owns it;
 * otherwise it waits for a manager, tasks and all.
 */
export const MAX_PROJECT_TASKS = 200;

export interface ProjectInput {
  /** The change set's id, sent with every press of the sheet. */
  once: Id;
  title: string;
  visibility: "org" | "private";
  /** A client account's key; a manager's to set. */
  client?: string | null;
  tasks: ProjectTask[];
}
export interface StartedProject { board: string; /** Proposed, and not made until a manager approves it. */ waiting: boolean }

export function startsAtOnce(actor: Actor): boolean {
  const caps = capabilitiesOf(actor);
  return caps.has("config.approve") || caps.has("boards.create");
}

const invalid = (m: string) => new DomainError("validation", m);
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const day = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const SUMMARY = "Start the project ";
/** An earlier press made it. */
function sameProject(p: ProposalView, input: ProjectInput): boolean {
  const op = (name: string) => p.operations.find((o) => o.op === name) as Record<string, unknown> | undefined;
  const list = (tasks: readonly ProjectTask[]) => JSON.stringify(tasks.map((t) => [t.title.trim(), t.who || null, t.due || null]));
  return p.summary === SUMMARY + input.title.trim() && op("create_board")?.visibility === input.visibility
    && (op("set_board_client")?.client ?? null) === (input.client || null) && list(p.review.tasks ?? []) === list(input.tasks);
}

export async function startProject(actor: Actor, input: ProjectInput): Promise<StartedProject> {
  if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
  requireCapability(actor, "config.propose");
  const manages = capabilitiesOf(actor).has("config.approve");
  // Approving asks a manager to confirm it's them; a project of their own needs that no more than a member's
  // does. Naming a client does.
  const approves = manages && !!input.client;
  const applies = startsAtOnce(actor);

  const mine = () => getProposal(actor, input.once).then((p) => (p.proposer.id === actor.principal.id ? p : null))
    .catch((e) => { if (isDomainError(e) && e.code === "not_found") return null; throw e; });
  let p: ProposalView | null = await mine();
  // A press whose answer never arrived may have gone through, and the sheet been typed on since: that is
  // never dropped unsaid.
  if (p && (p.status === "applied" || p.status === "open") && !sameProject(p, input))
    throw invalid(`“${p.summary!.slice(SUMMARY.length)}” was already ${p.status === "applied" ? "started, without your last changes. Open it and add them there, or press the button again to start another." : "sent to a manager, without your last changes. Press the button again to send this one too."}`);
  if (!p) {
    const made = await compose(actor, input, { manages, applies });
    try {
      p = await proposeChanges(actor, { summary: made.summary, operations: made.operations }, { kind: "project", id: input.once, tasks: made.tasks });
    } catch (e) {
      p = await mine();
      if (!p) throw e;
    }
  }
  const board = (p.operations.find((o) => o.op === "create_board") as { key: string }).key;
  if (p.status === "applied") return { board, waiting: false };
  if (p.status !== "open") throw invalid("That didn't go through. Press the button again.");
  if (!applies) return { board, waiting: true };
  try {
    if (approves) await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
    await applyProposal(actor, { proposalId: p.id, version: p.version });
  } catch (e) {
    if ((await mine())?.status === "applied") return { board, waiting: false };
    // No half-started proposal is left for someone to approve later.
    await withdrawProposal(actor, { proposalId: p.id }).catch(() => {});
    throw e;
  }
  return { board, waiting: false };
}

async function compose(actor: Actor, input: ProjectInput, { manages, applies }: { manages: boolean; applies: boolean }) {
  const title = input.title.trim();
  if (!title) throw invalid("Name the project first.");
  if (title.length > 200 || !isStorableText(title)) throw invalid("A project's title is at most 200 characters of ordinary text.");
  if (input.tasks.length > MAX_PROJECT_TASKS) throw invalid(`A new project takes at most ${MAX_PROJECT_TASKS} tasks. Import the rest from a file once it exists.`);
  if (input.client && !manages) throw new DomainError("forbidden", "A manager sets a project's client.");
  const ws = actor.principal.workspaceId;
  // Taken keys of boards the person can't see too, so theirs never collides with one.
  const { boardKeys, typeKeys, people } = await withReadSnapshot(async (tx) => ({
    boardKeys: (await rows<{ key: string }>(tx, sql`SELECT key FROM board WHERE workspace_id = ${ws}`)).map((r) => r.key),
    typeKeys: (await rows<{ key: string }>(tx, sql`SELECT key FROM object_type WHERE workspace_id = ${ws}`)).map((r) => r.key),
    people: await rows<{ id: Id; name: string; email: string }>(tx, sql`
      SELECT id, name, email FROM principal WHERE workspace_id = ${ws} AND kind = 'member' AND deactivated_at IS NULL`),
  }));
  const person = new Map(people.map((x) => [x.id, x]));
  const tasks = input.tasks.map((t, i): ProjectTask => {
    const name = t.title.trim();
    if (!name || name.length > 500 || !isStorableText(name)) throw invalid(`Task ${i + 1} needs a name of at most 500 characters.`);
    if (t.who && !person.has(t.who)) throw invalid(`Task ${i + 1} names someone who isn't a member here.`);
    if (t.due && !isDay(t.due)) throw invalid(`Task ${i + 1} has a date that doesn't exist.`);
    return { title: name, who: t.who || null, due: t.due || null };
  });

  const noun = singularNoun(title).slice(0, 190);
  // Its records are tasks; their IDs still say whose ("WARE-1").
  const operations = newBoardOps({ name: title, recordName: "Task", existingType: null, visibility: input.visibility, boardKeys, typeKeys, starter: true })
    .map((op) => op.op === "create_object_type" ? { ...op, numberPrefix: numberPrefix(noun) }
      : op.op === "create_field" && op.key === "owner" ? { ...op, name: "Who" }
      : op.op === "create_field" && op.key === "due" ? { ...op, name: "Due" }
      : op.op === "create_stage" && op.key === "working" ? { ...op, label: "Doing" } : op);
  const board = fieldKey(title, boardKeys);
  if (input.visibility === "private") {
    // Someone given a task must be able to open it, and a manager owns a board that waited for one.
    const added = new Set(tasks.flatMap((t) => (t.who ? [t.who] : [])));
    if (!applies) added.add(actor.principal.id);
    else added.delete(actor.principal.id);
    for (const id of added) operations.push({ op: "set_board_member", board, principal: person.get(id)!.email, preset: "edit_all" });
  }
  if (input.client) operations.push({ op: "set_board_client", board, client: input.client });

  const lines: Change[] = tasks.map((t, i) => ({
    entity: "task", action: "create", path: `${board}/${i + 1}`, id: input.once,
    text: `Add the task "${t.title}"${t.who ? ` for ${person.get(t.who)!.name}` : ""}${t.due ? `, due ${day(t.due)}` : ""}`,
  }));
  return { summary: SUMMARY + title, operations, tasks: { list: tasks, lines } };
}
