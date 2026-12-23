import { recordPath, SUITE_RECORDS, type SuiteRecord } from "@codefox/shared/apps/records.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { UpstreamTool } from "./gateway";
import { effect } from "./toolindex";

/**
 * The card is worked out from the call itself, never from a word the model wrote about it, so it cannot say
 * one thing and run another. An argument with no plain reading is still shown, never left out.
 */

/**
 * `send` reaches other people or another service, `publish` the public, `delete` takes something away. The
 * card says none can be undone.
 */
export type ChangeKind = "edit" | "send" | "publish" | "delete";

export interface AskRecord {
  app: AppId;
  appName: string;
  noun: string;
  label: string;
  /** Null when this server does not know where the product answers. */
  href: string | null;
}

export interface CardField {
  label: string;
  value: string;
  /** The call carries the id, so the card shows it beside the name. */
  id?: string;
}

export interface ChangeCard {
  /** All the browser sends back. It names the call kept here and holds none of it. */
  id: string;
  kind: ChangeKind;
  app: AppId;
  appName: string;
  title: string;
  records: AskRecord[];
  fields: CardField[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

const verb = (...verbs: string[]) => new RegExp(`^[a-z0-9]+_(?:${verbs.join("|")})_`);
const DELETES = verb("delete", "erase", "forget", "purge", "void", "revoke", "discard", "merge");
/** These can be put back, so only one the product marks destructive is drawn as a deletion. */
const TAKES_AWAY = verb("remove", "archive", "suspend", "disconnect");
const PUBLISHES = verb("publish", "post", "schedule", "launch");
/** Reaches people by name or address: the card has to say whom. */
const TO_PEOPLE = verb("send", "resend", "bulk_send", "email", "invite", "remind", "reply", "place_call", "start_call", "schedule_campaign", "(?:start|publish|resume)_(?:journey|sequence)");
const SENDS = verb("share", "dispatch");

/**
 * The product's own hints decide, and the name can only make it look more serious: a tool that says it
 * destroys is never drawn as a small edit.
 */
export function changeKind(tool: UpstreamTool): ChangeKind {
  const does = effect(tool.annotations);
  const name = `${tool.name}_`;
  if (DELETES.test(name) || (TAKES_AWAY.test(name) && does !== "write")) return "delete";
  if (TO_PEOPLE.test(name)) return "send";
  if (PUBLISHES.test(name) && does !== "write") return "publish";
  if (SENDS.test(name) || does.endsWith("external")) return "send";
  return does === "write" ? "edit" : "delete";
}

/** Bidirectional overrides and control characters can make a line read as something it is not. */
export const plain = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069]/g, "");

export function words(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .replace(/ (?:ids?|centimes|cents|minor)$/, "")
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** They only make a repeat safe or guard against a stale screen: nothing a person decides. */
const NOT_SHOWN = new Set(["idempotency_key", "idempotencyKey", "expected_version", "expectedVersion"]);
/** Past this a card could not be read, so the change is not offered here at all. */
const MAX_FIELDS = 60;
const MAX_CHARS = 20_000;

const snake = (type: string): string => type.replace(/-/g, "_");
const looksLikeId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{4,80}$/.test(v) && /[0-9_]/.test(v);

/** By the argument's own name first, then by the tool's. */
export function argumentRecord(app: AppId, tool: string, key: string, value: unknown): SuiteRecord | null {
  if (!looksLikeId(value)) return null;
  const rows = SUITE_RECORDS[app] ?? [];
  const stem = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/_?ids?$/, "");
  const named = rows.filter((row) => (stem ? snake(row.type) === stem || row.read?.arg === key : true));
  const row = named
    .filter((r) => (stem && snake(r.type) === stem) || tool.includes(`_${snake(r.type)}`))
    .sort((a, b) => Number(tool.includes(`_${snake(b.type)}`)) - Number(tool.includes(`_${snake(a.type)}`)) || b.type.length - a.type.length)[0];
  const found = row ?? (stem ? named[0] : undefined);
  return found ? { app, type: found.type, noun: found.noun, id: value } : null;
}

/** At most ten. */
export function cardRecords(app: AppId, tool: string, args: Obj): Array<SuiteRecord & { key: string }> {
  return Object.entries(args)
    .flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((one) => ({ key, record: argumentRecord(app, tool, key, one) })))
    .flatMap(({ key, record }) => (record ? [{ ...record, key }] : []))
    .slice(0, 10);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function sayText(text: string, zone: string): string {
  const at = DAY.test(text) ? Date.parse(`${text}T00:00:00Z`) : INSTANT.test(text) ? Date.parse(text) : NaN;
  if (Number.isNaN(at)) return plain(text) || "Empty";
  return DAY.test(text)
    ? new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "UTC" }).format(at)
    : `${new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short", timeZone: zone }).format(at)} (${zone})`;
}

/** In its own currency when the call names one. */
function sayMinor(value: unknown, currency: unknown): string | null {
  const minor = typeof value === "number" ? value : typeof value === "string" && /^-?\d{1,15}$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(minor)) return null;
  try {
    const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: String(currency) });
    return money.format(minor / 10 ** (money.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return `${(minor / 100).toFixed(2)} (no currency given)`;
  }
}

/**
 * An id is shown beside its name, and alone when nobody has named it. Null when the call is too large to read
 * on a card.
 */
export function cardFields(args: Obj, options: { schema: unknown; zone: string; skip: ReadonlySet<string>; nameOf(id: string): string | undefined }): CardField[] | null {
  const { schema, zone, skip, nameOf } = options;
  const out: CardField[] = [];
  const properties = isObj(schema) && isObj(schema.properties) ? schema.properties : {};

  const add = (label: string, key: string, value: unknown, beside: Obj): void => {
    if (value === undefined || out.length > MAX_FIELDS) return;
    const minor = /(?:Centimes|Cents|_minor|_cents)$/.test(key) ? sayMinor(value, beside.currency) : null;
    if (minor) out.push({ label, value: minor });
    else if (value === null) out.push({ label, value: "Cleared" });
    else if (typeof value === "boolean") out.push({ label, value: value ? "Yes" : "No" });
    else if (typeof value === "string") {
      const name = nameOf(value);
      out.push(name ? { label, value: name, id: value } : { label, value: sayText(value, zone) });
    }
    else if (typeof value === "number") out.push({ label, value: String(value) });
    else if (Array.isArray(value)) {
      if (!value.length) out.push({ label, value: "None" });
      else if (value.every((v) => typeof v !== "object" || v === null)) {
        const ids = value.filter((v): v is string => typeof v === "string" && nameOf(v) !== undefined);
        out.push({
          label,
          value: value.map((v) => (typeof v === "string" ? (nameOf(v) ?? sayText(v, zone)) : String(v))).join(", "),
          ...(ids.length ? { id: ids.join(", ") } : {}),
        });
      }
      else value.forEach((v, i) => add(`${label} ${i + 1}`, key, v, beside));
    } else if (isObj(value)) {
      const inside = Object.entries(value);
      if (!inside.length) out.push({ label, value: "Empty" });
      for (const [name, v] of inside) add(`${label}: ${words(name).toLowerCase()}`, name, v, value);
    }
  };

  for (const [key, value] of Object.entries(args)) {
    if (NOT_SHOWN.has(key) || skip.has(key)) continue;
    const own = isObj(properties[key]) ? (properties[key] as Obj).title : undefined;
    add(typeof own === "string" && own.trim() ? own.trim() : words(key) || "Id", key, value, args);
  }
  return out.length > MAX_FIELDS || out.reduce((n, f) => n + f.value.length, 0) > MAX_CHARS ? null : out;
}

/** A send carrying one of these says whom it reaches by itself. */
const PEOPLE = /^(?:to|cc|bcc|people|recipients?|emails?|signers?|attendees|invitees?|rows|phones?|numbers?)$/i;
const PERSON_ID = /(?:^|_)(?:recipient|invitee|contact|lead|person|people|identity|user|member|customer|attendee|signer)_ids?$/;
const ID = /(?:^|_)ids?$/;
const snakeKey = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** Something that cannot be undone is never offered with one of these. */
export function unnamedIds(app: AppId, tool: string, args: Obj, nameOf: (id: string) => string | undefined): string[] {
  const out: string[] = [];
  const walk = (o: Obj): void => {
    for (const [key, value] of Object.entries(o)) {
      if (NOT_SHOWN.has(key)) continue;
      for (const one of [value].flat()) {
        if (isObj(one)) walk(one);
        else if (typeof one === "string" && one && (ID.test(snakeKey(key)) || argumentRecord(app, tool, key, one)) && !nameOf(one)) out.push(one);
      }
    }
  };
  walk(args);
  return out;
}

type Audience =
  /** In words, when that is not a person outside. */
  | string
  /** The call names the person after all. */
  | null
  | { tool: string; arg: string; more?: Obj; who(answer: Obj): unknown[]; count?(answer: Obj): unknown };

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const CAMPAIGN: Audience = {
  tool: "get_campaign",
  arg: "campaign_id",
  who: (a) => {
    if (!isObj(a.audience)) return [];
    if (a.audience.kind === "segment") return [a.audience.segment];
    return a.audience.kind === "everyone_on_the_topic" && isObj(a.topic) ? [`Everyone on ${String(a.topic.name)}`] : [];
  },
  count: (a) => (isObj(a.audience_split) ? a.audience_split.will_receive : null),
};

/** Everybody, or nobody when one page is not all of them: a card never names some and sends to more. */
const wholeList = (a: Obj): unknown[] => (typeof a.total === "number" && a.total > list(a.recipients).length ? [] : list(a.recipients));

/**
 * Sends whose people are not in the call: where the product says who they are. A send in neither place is not
 * offered.
 */
const AUDIENCES: Readonly<Record<string, Audience | ((args: Obj) => Audience)>> = {
  corsac_send_document: { tool: "get_document", arg: "document_id", who: (a) => list(a.recipients) },
  // The same tool writes to the visitor and leaves a note they never see.
  culpeo_send_message: (args) => (args.kind === "note" ? "The people who work in this inbox, not the visitor" : { tool: "get_conversation", arg: "id", who: (a) => [a] }),
  fennec_send_rebook_email: { tool: "get_task", arg: "taskId", who: (a) => [a.contact ?? a.record] },
  fennec_send_agent_feedback: "The agents' Slack channel, which the sales team reads too",
  pampas_send_invites: (args) => (args.recipientId ? null : { tool: "list_recipients", arg: "formId", more: { status: "created", limit: 500 }, who: wholeList }),
  pampas_send_reminders: { tool: "list_recipients", arg: "formId", more: { limit: 500 }, who: (a) => wholeList(a).filter((r) => isObj(r) && r.status !== "submitted" && r.status !== "expired") },
  cape_resend_fennec_delivery: "Fennec",
  growth_send_campaign: CAMPAIGN,
  growth_schedule_campaign: CAMPAIGN,
  growth_send_outreach_reply: { tool: "get_outreach_reply", arg: "reply_id", who: (a) => [a.reply] },
  growth_send_ad_conversion_again: "The ad platform",
  growth_send_past_ad_conversions: "The ad platforms",
};

/** However a product spells a person, or null. */
function person(v: unknown): string | null {
  if (typeof v === "string") return plain(v).trim() || null;
  if (!isObj(v)) return null;
  const say = (...keys: string[]) => keys.map((k) => v[k]).find((x): x is string => typeof x === "string" && !!x.trim());
  const name = say("name", "contactName", "person");
  const at = say("email", "contactEmail", "from", "phone");
  return plain(name && at ? `${name} (${at})` : (name ?? at ?? "")) || null;
}

export type Reached =
  /** Or it reaches nobody. */
  | { kind: "in-call" }
  | { kind: "known"; words: string }
  | { kind: "read"; tool: string; args: Obj; from(answer: Obj): { words: string; same: string } | null }
  | { kind: "unknown" };

/** `same` leaves out a running count, which moves by itself. */
export function reached(tool: UpstreamTool, title: string, args: Obj): Reached {
  if (!TO_PEOPLE.test(`${tool.name}_`)) return { kind: "in-call" };
  // The products' own title for a test ("Send yourself a test"); a contact in it is only whose copy to show.
  if (/\byourself\b/i.test(title)) return { kind: "known", words: "You" };
  const of = AUDIENCES[tool.name];
  const audience = typeof of === "function" ? of(args) : of;
  if (!audience) {
    const given = Object.entries(args).some(([key, v]) => v !== null && v !== "" && (!Array.isArray(v) || v.length > 0) && (PEOPLE.test(key) || PERSON_ID.test(snakeKey(key))));
    return { kind: given ? "in-call" : "unknown" };
  }
  if (typeof audience === "string") return { kind: "known", words: audience };
  const prefix = tool.name.slice(0, tool.name.indexOf("_"));
  return {
    kind: "read",
    tool: `${prefix}_${audience.tool}`,
    args: { [audience.arg]: args[audience.arg], ...audience.more },
    from: (answer) => {
      const who = audience.who(answer).flatMap((one) => person(one) ?? []);
      if (!who.length) return null;
      const count = audience.count?.(answer);
      const said = `${who.slice(0, 20).join(", ")}${who.length > 20 ? ` and ${who.length - 20} more` : ""}`;
      return { words: typeof count === "number" ? `${said}: ${count.toLocaleString("en-GB")} ${count === 1 ? "person" : "people"} now` : said, same: who.join("\n") };
    },
  };
}

/** Where a record stands: what somebody sending, publishing or deleting it looked at. */
const STANDING = new Set(["version", "revision", "updatedat", "status", "state", "stage", "stageid", "email", "phone"]);

/**
 * To tell later whether the record still says the same: for an edit the values it replaces, for anything that
 * cannot be undone also where the record stands. A product's clock or counter is in neither, so it never holds
 * a change up.
 */
export function standing(kind: ChangeKind, args: Obj, record: Obj): string {
  const flat = (key: string) => key.replace(/[_-]/g, "").toLowerCase();
  const touched = new Set(Object.entries(args).flatMap(([key, v]) => [key, ...(isObj(v) ? Object.keys(v) : [])]).map(flat));
  const out: string[] = [];
  const walk = (o: Obj, depth: number): void => {
    for (const [key, v] of Object.entries(o)) {
      if (touched.has(flat(key)) || (kind !== "edit" && STANDING.has(flat(key)))) out.push(`${key}=${(JSON.stringify(v) ?? "").slice(0, 2_000)}`);
      else if (isObj(v) && depth < 2) walk(v, depth + 1);
    }
  };
  walk(record, 0);
  return out.sort().join("\n");
}

/** In words the model can act on; null when it is whole. */
export function argumentProblem(schema: unknown, args: Obj): string | null {
  if ("confirm" in args) return "Leave confirm out: the person confirms on the card, never you.";
  if (!isObj(schema)) return null;
  const missing = (Array.isArray(schema.required) ? schema.required : []).filter((k): k is string => typeof k === "string" && k !== "confirm" && args[k] === undefined);
  if (missing.length) return `Missing: ${missing.join(", ")}. Look the values up or ask the person; never invent them.`;
  if (schema.additionalProperties === false && isObj(schema.properties)) {
    const known = schema.properties;
    const extra = Object.keys(args).filter((k) => !(k in known));
    if (extra.length) return `This tool takes no ${extra.join(", ")}.`;
  }
  return null;
}

/** On its product's own origin, or null. */
export function recordHref(record: SuiteRecord, origin: string | null): string | null {
  const path = recordPath(record.app, record.type, record.id);
  return origin && path ? `${origin.replace(/\/+$/, "")}${path}` : null;
}
