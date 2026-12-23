import { randomUUID } from "node:crypto";
import { recordRead, SUITE_RECORDS, type SuiteRecord } from "@codefox/shared/apps/records.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { directiveRefusal, recorder } from "./call";
import { reachableTools, runGatewayTool, type UpstreamTool } from "./gateway";
import { prefixFor, productName } from "./names";
import { actionTitle, appOf, clip, isRead, onlyInAdmin, resultText, type PaletteContext, type ToolResult } from "./palette";
import {
  argumentProblem,
  cardFields,
  cardRecords,
  changeKind,
  plain,
  reached,
  recordHref,
  standing,
  unnamedIds,
  type AskRecord,
  type ChangeCard,
} from "./palette-card";

/**
 * The one road for a change from the palette, by the assistant or a form.
 * - **A change is kept here before anybody is asked.** `proposeChange` keeps the call and hands out an id;
 * `runChange` runs it, once. The browser cannot say "confirmed", and nothing it sends beside the id is read.
 * - **An owner's rule is asked twice** (`directiveRefusal`): before the card, and when it is pressed.
 * - **The card is checked again when it is pressed**: access is read live, and a change whose record is gone,
 * out of reach or no longer what the card showed does not run.
 * This does not stop a script already running on a suite app's page, which has the person's session: it is
 * held to what the person may do in that app, is audited, and cannot change Admin (`onlyInAdmin`).
 */

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
export const line = (v: unknown, max: number): string => plain(typeof v === "string" ? v.slice(0, max * 4) : "").replace(/\s+/g, " ").trim().slice(0, max);

/** By record id: the same call looked at again must say the same. */
type Seen = Readonly<Record<string, { what: string; said: string }>>;

export interface ProposedCall {
  tool: string;
  app: AppId;
  /** As text, so nothing holds a reference that could change them. */
  args: string;
  seen: Seen;
}

export interface ChangeOutcome {
  ok: boolean;
  message?: string;
  record?: AskRecord;
}

const PENDING_TTL_MS = 30 * 60_000;
const PENDING_MAX = 5_000;

type Kept = { owner: string; until: number; call: ProposedCall; state: "waiting" | "running" | "done"; outcome?: ChangeOutcome };
type Claim = { state: "yours"; call: ProposedCall } | { state: "running" } | { state: "done"; outcome: ChangeOutcome } | { state: "gone" };

/**
 * In this process only. An id is random, belongs to one person, lasts half an hour and is taken once. A
 * restart forgets them all, and then a click runs nothing.
 */
export class PendingChanges {
  private readonly kept = new Map<string, Kept>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  propose(owner: string, call: ProposedCall): string {
    for (const [id, k] of this.kept) if (k.until <= this.now() && k.state !== "running") this.kept.delete(id);
    if (this.kept.size >= PENDING_MAX) this.kept.delete(this.kept.keys().next().value!);
    const id = randomUUID();
    this.kept.set(id, { owner, until: this.now() + PENDING_TTL_MS, call, state: "waiting" });
    return id;
  }

  private find(owner: string, id: string): Kept | null {
    const kept = this.kept.get(id);
    return kept && kept.owner === owner && (kept.until > this.now() || kept.state === "running") ? kept : null;
  }

  /** Only the first claim is `yours`. */
  claim(owner: string, id: string): Claim {
    const kept = this.find(owner, id);
    if (!kept) return { state: "gone" };
    if (kept.state === "done") return { state: "done", outcome: kept.outcome! };
    if (kept.state === "running") return { state: "running" };
    kept.state = "running";
    return { state: "yours", call: kept.call };
  }

  settle(id: string, outcome: ChangeOutcome): void {
    const kept = this.kept.get(id);
    if (!kept) return;
    kept.state = "done";
    kept.outcome = outcome;
  }

  /** For a page that closed before it heard. Never runs anything. */
  look(owner: string, id: string): Exclude<Claim, { state: "yours" }> | { state: "waiting" } {
    const kept = this.find(owner, id);
    if (!kept) return { state: "gone" };
    return kept.state === "done" ? { state: "done", outcome: kept.outcome! } : { state: kept.state };
  }
}

const NAMES = ["name", "title", "label", "displayName", "display_name", "fullName", "full_name", "subject", "email"] as const;

function nameIn(o: Record<string, unknown>): string | undefined {
  for (const key of NAMES) if (typeof o[key] === "string" && (o[key] as string).trim()) return line(o[key], 120);
  const both = [o.firstName ?? o.first_name, o.lastName ?? o.last_name].filter((v): v is string => typeof v === "string" && !!v.trim());
  return both.length ? line(both.join(" "), 120) : undefined;
}

/** For a note or a comment, which has no name: its first words, in quotes. */
function wordsIn(o: Record<string, unknown>): string | undefined {
  const said = [o.body, o.text, o.content].find((v): v is string => typeof v === "string" && !!v.trim());
  return said && `“${line(said, 100)}”`;
}

/** Its `id`, or in a product that says `campaign_id` the one key of that shape it has. */
function idIn(o: Record<string, unknown>): string | null {
  if (typeof o.id === "string") return o.id;
  if ("id" in o) return null;
  const own = Object.keys(o).filter((key) => key.endsWith("_id"));
  const id = own.length === 1 ? o[own[0]!] : null;
  return typeof id === "string" ? id : null;
}

/** Text inside a value stays a string, so it can never pass for a record of its own. */
function jsonOf(said: string): unknown {
  const end = Math.max(said.lastIndexOf("}"), said.lastIndexOf("]"));
  if (!/^\s*[{[]/.test(said) || end < 0) return null;
  try {
    return JSON.parse(said.slice(0, end + 1)) as unknown;
  } catch {
    return null;
  }
}

export class Names {
  private readonly known = new Map<string, string>();
  get(id: string): string | undefined {
    return this.known.get(id);
  }
  set(id: string, name: string | undefined): void {
    if (name && !this.known.has(id)) this.known.set(id, name);
  }
  learn(said: string): void {
    let left = 4_000;
    const walk = (v: unknown, depth: number): void => {
      if (left-- <= 0 || depth > 8 || typeof v !== "object" || v === null) return;
      if (Array.isArray(v)) return v.forEach((one) => walk(one, depth + 1));
      const o = v as Record<string, unknown>;
      const id = idIn(o);
      if (id) this.set(id, nameIn(o) ?? wordsIn(o));
      for (const one of Object.values(o)) walk(one, depth + 1);
    };
    walk(jsonOf(said), 0);
  }
}

/** The object that carries its id, or the answer itself, whose id the read named. */
export function ownRecord(said: string, id: string): { name: string | undefined; record: Record<string, unknown> } | null {
  const answer = jsonOf(said);
  const top = obj(answer) ?? (Array.isArray(answer) ? obj(answer[0]) : null);
  if (!top) return null;
  const inside = Object.values(top).flatMap((v) => (Array.isArray(v) ? v.slice(0, 5) : [v])).map(obj);
  const own = [top, ...inside].find((o) => o?.id === id) ?? top;
  return { name: nameIn(own) ?? inside.map((o) => o && nameIn(o)).find(Boolean) ?? wordsIn(own), record: own };
}

export interface ChangeContext extends PaletteContext {
  pending: PendingChanges;
  person: { id: string; name: string | null; email: string };
  zone: string;
}

const ADMIN_ONLY = "Changes to Admin are made in Admin itself.";

const RULES: Readonly<Record<string, string>> = {
  tool_disabled: "An Owner has switched this off for assistants, in Admin.",
  tool_call_limit_exceeded: "You have reached the daily limit an Owner set for this, in Admin.",
  key_disabled: "An Owner has paused this connection, in Admin.",
  identity_disabled: "An Owner has paused assistants for you, in Admin.",
  directive_unavailable: "Admin could not check whether this is allowed just now.",
};

/** In the call log as any assistant's refused call is; null when it may run. */
async function ruledOut(tool: string, args: Record<string, unknown>, ctx: ChangeContext): Promise<string | null> {
  const code = await directiveRefusal(ctx.deps, tool);
  if (!code) return null;
  await recorder(ctx.deps, appOf(tool)!, tool, args, ctx.deps.now ?? Date.now)("refused", code);
  return RULES[code] ?? "An Owner's rule in Admin does not allow this.";
}

export const asked = (record: SuiteRecord, name: string | undefined, ctx: PaletteContext): AskRecord => ({
  app: record.app,
  appName: productName(record.app),
  noun: record.noun,
  label: name ?? `${record.noun.charAt(0).toUpperCase()}${record.noun.slice(1)}`,
  href: recordHref(record, ctx.origin(record.app)),
});

export type Tools = ReadonlyMap<string, UpstreamTool>;
export const toolsOf = async (ctx: PaletteContext): Promise<Tools> => new Map((await reachableTools(ctx.deps)).map((t) => [t.name, t]));

export function reader(record: SuiteRecord, tools: Tools): { tool: UpstreamTool; args: Record<string, unknown> } | null {
  const how = recordRead(record);
  const tool = how && tools.get(`${prefixFor(record.app)}_${how.tool}`);
  return how && tool && isRead(tool) ? { tool, args: how.args } : null;
}

interface Look {
  named: Map<string, AskRecord>;
  goesTo: { kind: "in-call" | "unknown" } | { kind: "known"; words: string };
  seen: Seen;
}

/** As the person: everything a card about this call has to be true about. */
async function lookAt(tool: UpstreamTool, args: Record<string, unknown>, tools: Tools, names: Names, ctx: ChangeContext): Promise<Look> {
  const app = appOf(tool.name)!;
  const kind = changeKind(tool);
  const named = new Map<string, AskRecord>();
  const seen: Record<string, { what: string; said: string }> = {};
  const read = async (name: string, given: Record<string, unknown>): Promise<string | null> => {
    const result = await runGatewayTool(name, given, ctx.deps).catch(() => null);
    return result && (result as ToolResult)?.isError !== true ? resultText(result) : null;
  };
  const reach = reached(tool, actionTitle(tool, app), args);
  const people = async (): Promise<Look["goesTo"]> => {
    if (reach.kind !== "read") return reach;
    const from = tools.get(reach.tool);
    const answer = from && isRead(from) ? obj(jsonOf((await read(reach.tool, reach.args)) ?? "")) : null;
    const found = answer && reach.from(answer);
    if (!found) return { kind: "unknown" };
    seen.people = { what: "who it goes to", said: found.same };
    return { kind: "known", words: found.words };
  };
  const [goesTo] = await Promise.all([
    people(),
    ...cardRecords(app, tool.name, args).map(async (r) => {
      const open = reader(r, tools);
      const said = open && (await read(open.tool.name, open.args));
      const own = said ? ownRecord(said, r.id) : null;
      if (!said || !own) return;
      names.learn(said);
      seen[`${r.type} ${r.id}`] = { what: own.name ?? `the ${r.noun}`, said: `${own.name ?? ""}\n${standing(kind, args, own.record)}` };
      if (own.name) named.set(r.id, asked(r, own.name, ctx));
    }),
  ]);
  return { named, goesTo, seen };
}

/** `why` is for whoever asked for the change: the model, or the person whose form it was. */
export type Proposed = { card: ChangeCard } | { why: string };

/**
 * The records are read here, by the ids in the call, so the card says what those are and not what anybody
 * called them. Something that cannot be undone is offered only when the card can name every record it touches,
 * and the people it goes to.
 */
export async function proposeChange(tool: UpstreamTool, args: Record<string, unknown>, tools: Tools, names: Names, ctx: ChangeContext): Promise<Proposed> {
  const app = appOf(tool.name)!;
  const name = productName(app);
  if (onlyInAdmin(tool, ctx)) {
    const at = ctx.origin(app);
    return { why: `${ADMIN_ONLY}${at ? ` Open ${at.replace(/\/+$/, "")}.` : ""}` };
  }
  const rule = await ruledOut(tool.name, args, ctx);
  if (rule) return { why: `${rule} It was not proposed.` };
  const problem = argumentProblem(tool.inputSchema, args);
  if (problem) return { why: problem };

  const { named, goesTo, seen } = await lookAt(tool, args, tools, names, ctx);
  const kind = changeKind(tool);
  const nameOf = (id: string) => named.get(id)?.label ?? names.get(id);
  if (kind !== "edit") {
    const unnamed = unnamedIds(app, tool.name, args, nameOf);
    if (unnamed.length) {
      return { why: `This cannot be undone, and ${name} has not said what ${unnamed.slice(0, 3).join(", ")} is called, so the card could not name it. Look it up in ${name} first; if that gives no name, it has to be done in ${name} itself.` };
    }
    if (goesTo.kind === "unknown") return { why: `This goes out to people, and ${name} does not say here who they are, so no card can. It has to be done in ${name} itself.` };
  }

  // An argument whose every record was named is shown as those records; any other stays a line of its own.
  const found = cardRecords(app, tool.name, args);
  const skip = new Set(Object.keys(args).filter((key) => found.some((r) => r.key === key) && [args[key]].flat().every((v) => typeof v === "string" && named.has(v))));
  const fields = cardFields(args, { schema: tool.inputSchema, zone: ctx.zone, skip, nameOf });
  if (!fields) return { why: `This change is too large to show on a card, so it cannot be made here. It can be made in ${name}, or in smaller parts.` };
  if (goesTo.kind === "known") fields.unshift({ label: "Goes to", value: goesTo.words });
  const id = ctx.pending.propose(ctx.person.id, { tool: tool.name, app, args: JSON.stringify(args), seen });
  return { card: { id, kind, app, appName: name, title: plain(actionTitle(tool, app)), records: found.filter((r) => skip.has(r.key)).map((r) => named.get(r.id)!), fields } };
}

/** For the model or the form's result. */
const SAID_CHARS = 20_000;

type Ended = { state: "done"; outcome: ChangeOutcome; app?: AppId; said?: string; changed?: true };
export type Pressed = Ended | { state: "running" } | { state: "gone" };

/** Null when nothing stands in its way. */
async function stoppedBy(call: ProposedCall, args: Record<string, unknown>, ctx: ChangeContext): Promise<{ why: string; changed?: true } | null> {
  const name = productName(call.app);
  const nothing = "Nothing was changed.";
  const tools = await toolsOf(ctx);
  const tool = tools.get(call.tool);
  if (!tool) {
    const reach = await ctx.deps.reach();
    const has = call.app === "management" ? reach.adminRole !== undefined : reach.upstreams.some((u) => u.app === call.app);
    return { why: has ? `${name} does not offer you this now. ${nothing}` : `You no longer have access to ${name}. ${nothing}` };
  }
  if (onlyInAdmin(tool, ctx)) return { why: `${ADMIN_ONLY} ${nothing}` };
  const rule = await ruledOut(call.tool, args, ctx);
  if (rule) return { why: `${rule} ${nothing}` };
  const { seen } = await lookAt(tool, args, tools, new Names(), ctx);
  for (const [key, { what, said }] of Object.entries(call.seen)) {
    const again = seen[key];
    if (!again) return { why: `${name} did not show ${what} when it was read again: it may be gone, or no longer yours to see. ${nothing}` };
    if (again.said !== said) return { why: `${what.charAt(0).toUpperCase()}${what.slice(1)} changed after this card was drawn. ${nothing}`, changed: true };
  }
  return null;
}

/** Once, or says why not. Everything is asked again first (`stoppedBy`); the product then decides for itself. */
export async function runChange(id: string, ctx: ChangeContext): Promise<Pressed> {
  const claim = ctx.pending.claim(ctx.person.id, id);
  if (claim.state !== "yours") return claim;
  const { tool, app } = claim.call;
  const args = JSON.parse(claim.call.args) as Record<string, unknown>;
  const settle = (outcome: ChangeOutcome, more: { said?: string; changed?: true } = {}): Ended => {
    ctx.pending.settle(id, outcome);
    return { state: "done", outcome, app, ...more };
  };
  const stopped = await stoppedBy(claim.call, args, ctx).catch(() => ({ why: `${productName(app)} could not be asked just now. Nothing was changed.`, changed: undefined }));
  if (stopped) return settle({ ok: false, message: stopped.why }, { said: stopped.why, ...(stopped.changed ? { changed: true } : {}) });
  try {
    // The click is the confirmation, so the product's own confirm gate is answered for this one call.
    const result = await runGatewayTool(tool, args, ctx.confirmedDeps ? ctx.confirmedDeps() : ctx.deps);
    const said = clip(resultText(result), SAID_CHARS);
    if ((result as ToolResult)?.isError === true) return settle({ ok: false, message: failureWords(said) }, { said });
    // The records the call named are on the card already.
    const made = madeRecord(app, tool, said);
    const onCard = made && cardRecords(app, tool, args).some((r) => r.id === made.id);
    return settle({ ok: true, ...(made && !onCard ? { record: asked(made, ownRecord(said, made.id)?.name, ctx) } : {}) }, { said });
  } catch {
    // It may have reached the product before it failed, so it is never offered again by this id.
    return settle({ ok: false, message: `${productName(app)} did not say how it went. Look at the record before asking again.` }, { said: "It is not known whether this ran." });
  }
}

type PaletteRun =
  | { ok: true; text: string; isError?: true }
  | { needsConfirm: true; tool: string; effect: ChangeCard["kind"]; card: ChangeCard }
  | { error: string; message: string; status: number };

/** A read runs at once, and a write answers its card. */
export async function paletteRun(name: string, args: Record<string, unknown>, ctx: ChangeContext): Promise<PaletteRun> {
  const tools = await toolsOf(ctx);
  const tool = tools.get(name);
  if (!tool) return { error: "unknown_tool", message: `${name} is not a tool you can reach.`, status: 404 };
  if (!isRead(tool)) {
    const { confirm: _gate, ...given } = args;
    const proposed = await proposeChange(tool, given, tools, new Names(), ctx);
    return "card" in proposed ? { needsConfirm: true, tool: name, effect: proposed.card.kind, card: proposed.card } : { ok: true, text: proposed.why, isError: true };
  }
  const result = await runGatewayTool(name, args, ctx.deps);
  const text = clip(resultText(result), SAID_CHARS);
  return (result as ToolResult)?.isError === true ? { ok: true, text, isError: true } : { ok: true, text };
}

/** The id its card came with, and nothing else. */
export async function paletteConfirm(id: string, ctx: ChangeContext): Promise<PaletteRun> {
  const pressed = await runChange(id, ctx);
  if (pressed.state === "gone") return { ok: true, text: "This was not confirmed in time, so nothing was changed. Run it again.", isError: true };
  if (pressed.state === "running") return { ok: true, text: "This is already running." };
  const text = pressed.said ?? pressed.outcome.message ?? "This has already run.";
  return pressed.outcome.ok ? { ok: true, text } : { ok: true, text: pressed.outcome.message ?? text, isError: true };
}

/** Its envelope's message, else its first line. */
function failureWords(said: string): string {
  // The gateway's own refusal: a rule that changed between the check and the call.
  const rule = RULES[/^Refused: (\w+)$/.exec(said.trim())?.[1] ?? ""];
  if (rule) return `${rule} Nothing was changed.`;
  const parsed = obj(jsonOf(said));
  const message = obj(parsed?.error)?.message ?? parsed?.message ?? parsed?.error;
  if (typeof message === "string" && message.trim()) return line(message, 300);
  return line(said, 300) || "It did not run.";
}

function madeRecord(app: AppId, tool: string, said: string): SuiteRecord | null {
  const row = (SUITE_RECORDS[app] ?? []).filter((r) => new RegExp(`_${r.type.replace(/-/g, "_")}$`).test(tool)).sort((a, b) => b.type.length - a.type.length)[0];
  const own = obj(jsonOf(said));
  const inner = row && own ? (obj(own[row.type]) ?? own) : null;
  return row && typeof inner?.id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(inner.id) ? { app, type: row.type, noun: row.noun, id: inner.id } : null;
}
