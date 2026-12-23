import { invalidPath, invalidSyntax, invalidValue, ScimError } from "./errors";
import { normalisePath } from "./filter";

/**
 * Pure. Everything an identity provider sends beyond the fields below is ignored, by name: `roles` (SCIM
 * never sets a role), `password` (never stored), `groups`, the enterprise extension.
 * Accepts both IdPs' shapes: Entra's capitalised ops, `"False"` strings, `[{ value }]`-wrapped values and
 * value-path paths, and Okta's path-less `{ op: "replace", value: { active: false } }`.
 */

export interface UserDraft {
  userName: string;
  externalId: string | null;
  givenName: string | null;
  familyName: string | null;
  formatted: string | null;
  displayName: string | null;
  /** Null only while a draft is being built. */
  email: string | null;
  active: boolean;
}

export interface GroupDraft {
  displayName: string;
  externalId: string | null;
  /** In order, without repeats. */
  members: string[];
}

export interface PatchOp { op: "add" | "replace" | "remove"; path: string | null; value: unknown }

const MAX_OPS = 1000;
const MAX_PATH = 512;
export const MAX_TEXT = 256;
const EXTENSION_URN = /^urn:ietf:params:scim:schemas:extension:/i;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `schemas`, when present, names PatchOp. */
export function parsePatch(body: unknown): PatchOp[] {
  if (!isObject(body)) throw invalidSyntax("A PATCH body is a PatchOp object.");
  const schemas = body.schemas;
  if (schemas !== undefined && !(Array.isArray(schemas) && schemas.includes("urn:ietf:params:scim:api:messages:2.0:PatchOp")))
    throw invalidSyntax("A PATCH body's schemas name urn:ietf:params:scim:api:messages:2.0:PatchOp.");
  const ops = body.Operations ?? body.operations;
  if (!Array.isArray(ops) || ops.length === 0) throw invalidSyntax("A PATCH body carries a non-empty Operations array.");
  if (ops.length > MAX_OPS) throw new ScimError(413, "tooMany", `At most ${MAX_OPS} operations per PATCH.`, "too_many");
  return ops.map((o) => {
    if (!isObject(o) || typeof o.op !== "string") throw invalidSyntax("Each operation has an op.");
    const op = o.op.toLowerCase();
    if (op !== "add" && op !== "replace" && op !== "remove") throw invalidSyntax(`Unknown op "${o.op}": add, replace or remove.`);
    if (o.path !== undefined && o.path !== null && typeof o.path !== "string") throw invalidPath("A path is a string.");
    if (typeof o.path === "string" && o.path.length > MAX_PATH) throw invalidPath(`A path is at most ${MAX_PATH} characters.`);
    const path = typeof o.path === "string" && o.path.trim() ? o.path : null;
    if (path === null && op === "remove") throw new ScimError(400, "noTarget", "A remove names its path.", "no_target");
    if (path === null && !isObject(o.value)) throw invalidSyntax("An operation without a path carries an object value.");
    return { op, path, value: o.value };
  });
}

const MAX_IGNORED = 20;
const MAX_IGNORED_NAME = 100;
/** As the audit may keep it: a value filter is reduced to [], with one sub-attribute. */
const ATTR_PATH = /^[A-Za-z$][\w$:.-]*(\[\])?(\.[\w$-]+)?$/;

/**
 * Names only: a value filter loses its contents, anything that isn't an attribute path is counted rather
 * than copied, and at most 20 names of 100 characters are kept, so a call can't write its body into the
 * append-only audit.
 */
export function ignoredNames(raw: string[]): string[] {
  const names = new Set<string>();
  let other = 0;
  for (const r of raw) {
    const open = r.indexOf("["), close = r.lastIndexOf("]");
    const n = (open < 0 ? r : `${r.slice(0, open)}[]${close > open ? r.slice(close + 1) : ""}`).trim();
    if (names.has(n)) continue;
    if (names.size < MAX_IGNORED && n.length <= MAX_IGNORED_NAME && ATTR_PATH.test(n)) names.add(n);
    else other++;
  }
  return other ? [...names, `(${other} more)`] : [...names];
}

/** Controls, invisible format characters (zero-width, joiners, soft hyphen) and line separators. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
export { teamNameKey } from "@/lib/teams/name";

/** Nothing invisible, and white space as the app shows it (one space). */
function teamName(v: unknown): string {
  const t = text(v, "displayName")!;
  if (INVISIBLE.test(t)) throw invalidValue("A team name can't contain invisible or control characters.", "invalid_name");
  return t.replace(/\s+/g, " ");
}

/** Entra, before its compliance fix. */
function unwrap(v: unknown): unknown {
  return Array.isArray(v) && v.length === 1 && isObject(v[0]) && "value" in v[0] ? v[0].value : v;
}

function text(v: unknown, what: string, opts: { nullable?: boolean } = {}): string | null {
  v = unwrap(v);
  if (v === null || v === undefined) {
    if (opts.nullable) return null;
    throw invalidValue(`${what} is required.`);
  }
  if (typeof v !== "string") throw invalidValue(`${what} is a string.`);
  const t = v.trim();
  if (t.length > MAX_TEXT) throw invalidValue(`${what} is at most ${MAX_TEXT} characters.`);
  if (!t) {
    if (opts.nullable) return null;
    throw invalidValue(`${what} is required.`);
  }
  return t;
}

/** `true` / `false`, or Entra's pre-fix "True" / "False" strings. */
function bool(v: unknown, what: string): boolean {
  v = unwrap(v);
  if (typeof v === "boolean") return v;
  if (typeof v === "string" && /^(true|false)$/i.test(v.trim())) return v.trim().toLowerCase() === "true";
  throw invalidValue(`${what} is true or false.`);
}

/** The primary, else the work one, else the first. */
export function pickEmail(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) throw invalidValue("emails is a non-empty list.", "email_required");
  const items = v.map((e) => {
    if (!isObject(e)) throw invalidValue("Each email is an object with a value.");
    return e;
  });
  const chosen = items.find((e) => e.primary === true || e.primary === "true" || e.primary === "True")
    ?? items.find((e) => typeof e.type === "string" && e.type.toLowerCase() === "work")
    ?? items[0]!;
  return text(chosen.value, "An email address")!;
}

const NAME_PARTS: Record<string, "givenName" | "familyName" | "formatted"> = {
  givenname: "givenName", familyname: "familyName", formatted: "formatted",
};

/** `emails[type eq "work"].value` or `emails[primary eq true].value`. Another type is not ours. */
function emailFilterIsOurs(filter: string): boolean {
  const f = filter.trim().replace(/\s+/g, " ").toLowerCase();
  return f === 'type eq "work"' || f === "primary eq true" || f === 'primary eq "true"';
}

/** False when the attribute isn't Sechura's (ignored). */
function setUserAttr(d: UserDraft, op: PatchOp["op"], rawPath: string, value: unknown): boolean {
  if (EXTENSION_URN.test(rawPath.trim())) return false;
  const path = normalisePath(rawPath);
  const remove = op === "remove";
  const bracket = /^emails\[(.*)\](\.value)?$/.exec(path);
  if (bracket) {
    if (!emailFilterIsOurs(bracket[1]!)) return false;
    if (remove) throw invalidValue("A Sechura member needs an email address.", "email_required");
    const v = bracket[2] ? value : isObject(unwrap(value)) ? (unwrap(value) as Record<string, unknown>).value : value;
    d.email = text(v, "An email address");
    return true;
  }
  switch (path) {
    case "active":
      if (remove) throw invalidValue("active can be replaced, not removed.");
      d.active = bool(value, "active");
      return true;
    case "username":
      if (remove) throw invalidValue("userName is required.");
      d.userName = text(value, "userName")!;
      return true;
    case "externalid":
      d.externalId = remove ? null : text(value, "externalId", { nullable: true });
      return true;
    case "displayname":
      d.displayName = remove ? null : text(value, "displayName", { nullable: true });
      return true;
    case "name": {
      if (remove) { d.givenName = d.familyName = d.formatted = null; return true; }
      const v = unwrap(value);
      if (!isObject(v)) throw invalidValue("name is an object.");
      if (op === "replace") d.givenName = d.familyName = d.formatted = null;
      for (const [k, part] of Object.entries(v)) {
        const key = NAME_PARTS[k.toLowerCase()];
        if (key) d[key] = text(part, `name.${key}`, { nullable: true });
      }
      return true;
    }
    case "emails":
    case "emails.value":
      if (remove) throw invalidValue("A Sechura member needs an email address.", "email_required");
      d.email = path === "emails.value" ? text(value, "An email address") : pickEmail(Array.isArray(value) ? value : [value]);
      return true;
    default: {
      const part = /^name\.(\w+)$/.exec(path);
      const key = part ? NAME_PARTS[part[1]!] : undefined;
      if (!key) return false;
      d[key] = remove ? null : text(value, `name.${key}`, { nullable: true });
      return true;
    }
  }
}

export function applyUserOps(start: UserDraft, ops: PatchOp[]): { draft: UserDraft; ignored: string[] } {
  const d = { ...start };
  const ignored: string[] = [];
  for (const o of ops) {
    if (o.path !== null) {
      if (!setUserAttr(d, o.op, o.path, o.value)) ignored.push(o.path);
      continue;
    }
    for (const [k, v] of Object.entries(o.value as Record<string, unknown>)) {
      if (k === "schemas" || k === "id" || k === "meta") continue;
      if (/^urn:ietf:params:scim:schemas:core:2\.0:user$/i.test(k) && isObject(v)) {
        for (const [k2, v2] of Object.entries(v)) if (!setUserAttr(d, o.op, k2, v2)) ignored.push(k2);
        continue;
      }
      if (!setUserAttr(d, o.op, k, v)) ignored.push(k);
    }
  }
  return { draft: d, ignored: ignoredNames(ignored) };
}

const USER_KEYS = new Set(["schemas", "id", "meta", "username", "externalid", "name", "displayname", "emails", "active"]);

/**
 * PUT overwrites what it carries; what it leaves out stays as in `base`, except that a `name` object
 * replaces the name whole. A PUT never deactivates by omission.
 */
export function userFromResource(body: unknown, base?: UserDraft): { draft: UserDraft; ignored: string[] } {
  if (!isObject(body)) throw invalidSyntax("A User is a JSON object.");
  const d: UserDraft = base ? { ...base } : {
    userName: "", externalId: null, givenName: null, familyName: null, formatted: null, displayName: null, email: null, active: true,
  };
  const lower = new Map(Object.entries(body).map(([k, v]) => [k.toLowerCase(), v]));
  d.userName = text(lower.get("username"), "userName")!;
  if (lower.has("externalid")) d.externalId = text(lower.get("externalid"), "externalId", { nullable: true });
  if (lower.has("displayname")) d.displayName = text(lower.get("displayname"), "displayName", { nullable: true });
  if (lower.has("name")) setUserAttr(d, "replace", "name", lower.get("name") ?? {});
  if (lower.get("emails") !== undefined && lower.get("emails") !== null) d.email = pickEmail(lower.get("emails"));
  if (lower.has("active") && lower.get("active") !== null) d.active = bool(lower.get("active"), "active");
  return { draft: d, ignored: ignoredNames([...lower.keys()].filter((k) => !USER_KEYS.has(k) && !k.startsWith("urn:"))) };
}

/** displayName, else name.formatted, else given + family, else userName. */
export function principalName(d: UserDraft): string {
  const joined = [d.givenName, d.familyName].filter(Boolean).join(" ");
  return (d.displayName || d.formatted || joined || d.userName).slice(0, 200);
}

function memberIds(v: unknown): string[] {
  const list = Array.isArray(v) ? v : [v];
  return list.map((m) => {
    if (!isObject(m) || typeof m.value !== "string" || !m.value.trim()) throw invalidValue("Each member is an object with a value (the user's id).");
    return m.value.trim();
  });
}

const uniq = (ids: string[]) => [...new Set(ids)];

function setGroupAttr(d: GroupDraft, op: PatchOp["op"], rawPath: string, value: unknown, selfId: string | null): boolean {
  if (EXTENSION_URN.test(rawPath.trim())) return false;
  const path = normalisePath(rawPath);
  const remove = op === "remove";
  const filtered = /^members\[\s*value\s+eq\s+("(?:[^"\\]|\\.)*")\s*\]$/i.exec(rawPath.trim());
  if (filtered) {
    if (!remove) throw invalidPath("A members[value eq …] path is for remove; add members with path members.");
    const id = JSON.parse(filtered[1]!) as string;
    d.members = d.members.filter((m) => m !== id);
    return true;
  }
  switch (path) {
    case "displayname":
      if (remove) throw invalidValue("displayName is required.");
      d.displayName = teamName(value);
      return true;
    case "externalid":
      d.externalId = remove ? null : text(value, "externalId", { nullable: true });
      return true;
    case "members":
      if (op === "add") d.members = uniq([...d.members, ...memberIds(value)]);
      else if (op === "replace") d.members = uniq(value === null || value === undefined ? [] : memberIds(value));
      else if (value === undefined || value === null) d.members = [];
      else { const gone = new Set(memberIds(value)); d.members = d.members.filter((m) => !gone.has(m)); }
      return true;
    case "id":
      if (selfId !== null && value !== selfId) throw new ScimError(400, "mutability", "A group's id can't change.", "immutable_id");
      return true;
    default:
      return false;
  }
}

export function applyGroupOps(start: GroupDraft, ops: PatchOp[], selfId: string): { draft: GroupDraft; ignored: string[] } {
  const d: GroupDraft = { ...start, members: [...start.members] };
  const ignored: string[] = [];
  for (const o of ops) {
    if (o.path !== null) {
      if (!setGroupAttr(d, o.op, o.path, o.value, selfId)) ignored.push(o.path);
      continue;
    }
    for (const [k, v] of Object.entries(o.value as Record<string, unknown>)) {
      if (k === "schemas" || k === "meta") continue;
      if (!setGroupAttr(d, o.op, k, v, selfId)) ignored.push(k);
    }
  }
  return { draft: d, ignored: ignoredNames(ignored) };
}

/** `members` left out of a PUT stays as it was. */
export function groupFromResource(body: unknown, base?: GroupDraft): GroupDraft {
  if (!isObject(body)) throw invalidSyntax("A Group is a JSON object.");
  const lower = new Map(Object.entries(body).map(([k, v]) => [k.toLowerCase(), v]));
  const d: GroupDraft = base ? { ...base, members: [...base.members] } : { displayName: "", externalId: null, members: [] };
  d.displayName = teamName(lower.get("displayname"));
  if (lower.has("externalid")) d.externalId = text(lower.get("externalid"), "externalId", { nullable: true });
  if (lower.has("members")) { const m = lower.get("members"); d.members = uniq(m === null || m === undefined ? [] : memberIds(m)); }
  return d;
}
