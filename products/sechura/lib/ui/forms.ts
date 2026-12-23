import { randomBytes } from "node:crypto";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { capabilitiesOf, requireCapability, requireUiApproval } from "@/lib/access/capabilities";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { fieldType } from "@/lib/core/fields/registry";
import { createRecord } from "@/lib/core/records/commands";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { listViews } from "@/lib/core/views/commands";
import { FORM_CHOICE_TYPES, FORM_FIELD_TYPES, type BoardView, type FormSettings } from "@/lib/core/views/types";
import { activeQuestions, CLOSED_WORDS, conditionHolds, formClosed, prefillFrom, redirectAllowed } from "@/lib/core/views/form-logic";
import { formRedirectOrigins, mustAsk } from "@/lib/core/views/form-rules";
import { readWeekStart } from "@/lib/core/workspace/settings";
import type { WeekStart } from "@/lib/calendar-week";
import { embedOrigin } from "@/lib/public/policy";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { toUiError, type UiState } from "./run";
import { formData, type FormData } from "./view-data";

/**
 * A submission is exactly one `createRecord`, so validation and access are the command's.
 * - internal: the signed-in submitter is the actor.
 * - public (`/f/<token>`): the token only lets someone CREATE, never read. The actor is the admin who
 * published the link, re-loaded on every submission, so the link stops working the moment they can no
 * longer create on the board. Nothing about the created record is returned.
 * Anything but the form's own fields is refused. A closed form refuses before anything is made; each
 * response is counted in the same transaction as its record, so two at once can't both take the last
 * place.
 */
export interface FormSubmission { title: string; values: Record<string, unknown> }
/** `workspaceId` is for the brand the page wears; app/f/[token] keeps it on the server. */
export interface PublicForm extends FormData { workspaceId: Id; weekStart: WeekStart }

const CLOSED = CLOSED_WORDS;
const invalid = (m: string) => new DomainError("validation", m);

function onlyFormFields(settings: FormSettings, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (!settings.fields.includes(k)) throw invalid("That form doesn't ask for this.");
    if (v !== null && v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

async function formView(tx: Tx, actor: Actor, board: string, key: string): Promise<BoardView> {
  const view = (await listViews(tx, actor, board)).find((v) => v.key === key);
  if (!view || view.kind !== "form" || !view.definition.form) throw notFound("form");
  return view;
}

const wording = (settings: FormSettings, f: FieldDef) => settings.labels?.[f.key] ?? f.name;

/**
 * Answers to questions the conditions don't ask are dropped; a question the form insists on must be
 * answered while it is asked (a hidden one never is).
 */
export function answersOf(defs: ObjectTypeDef, settings: FormSettings, values: Record<string, unknown>): Record<string, unknown> {
  const fields = settings.fields.map((k) => defs.fields.find((f) => f.key === k && !f.archivedAt)).filter((f): f is FieldDef => !!f);
  const must = new Set(fields.filter(mustAsk).map((f) => f.key));
  // The command also accepts choice labels and stage ids. Compare them as the form's ids and stage keys, so
  // equivalent answers always enable the same questions. Invalid values are left for the command to reject.
  const compared = { ...values };
  for (const f of fields) {
    if (!Object.hasOwn(values, f.key) || !(FORM_CHOICE_TYPES as readonly string[]).includes(f.type)) continue;
    const stages = defs.stages.get(f.id) ?? [];
    const parsed = fieldType(f.type).parse(values[f.key], f, { stages });
    if (parsed.ok) compared[f.key] = f.type === "status" ? stages.find((s) => s.id === parsed.value)?.key : parsed.value;
  }
  const active = activeQuestions(settings, compared, must);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) if (active.has(k)) out[k] = v;
  const hidden = new Set(settings.prefill ? settings.hidden ?? [] : []);
  for (const f of fields) {
    if (!settings.required?.includes(f.key) || !active.has(f.key) || hidden.has(f.key)) continue;
    if (!conditionHolds({ field: f.key, op: "answered" }, out[f.key]))
      throw new DomainError("validation", `${wording(settings, f)}: please answer this.`, { field: f.key });
  }
  return out;
}

const closedRefusal = (message: string) => new DomainError("validation", message, { closed: true });

/** And since when (null: none counted yet). */
export async function formTally(tx: Tx, viewId: Id): Promise<{ responses: number; since: string } | null> {
  const t = await one<{ responses: number; since: unknown }>(tx, sql`SELECT responses, since FROM form_tally WHERE view_id = ${viewId}`);
  return t ? { responses: t.responses, since: toDate(t.since)!.toISOString() } : null;
}

/** Null while it takes responses. */
export async function formClosedWords(tx: Tx, view: Pick<BoardView, "id">, settings: FormSettings, workspaceId: Id, now = new Date()): Promise<string | null> {
  if (!settings.closesAt && !settings.maxResponses) return null;
  const closed = formClosed(settings, view.id ? (await formTally(tx, view.id))?.responses ?? 0 : 0, now);
  if (!closed) return null;
  if (settings.closedMessage) return settings.closedMessage;
  if (closed.why === "full") return "This form has had all the responses it can take.";
  const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${workspaceId}`))?.timezone ?? "Europe/London";
  return `This form closed on ${formatDateTime(closed.at, { timeZone: tz })}.`;
}

async function create(tx: Tx, actor: Actor, board: string, view: BoardView, input: FormSubmission, ref: string): Promise<RecordRow> {
  const settings = view.definition.form!;
  const closed = await formClosedWords(tx, view, settings, actor.principal.workspaceId);
  if (closed) throw closedRefusal(closed);
  const defs = await loadTypeDefs(tx, await boardTypeId(tx, view));
  const values = answersOf(defs, settings, onlyFormFields(settings, input.values ?? {}));
  const rec = await createRecord({ tx, actor, cause: "command", causeRef: ref }, { board, title: input.title, values });
  if (view.id) {
    // Under the tally row's lock, after the record: a refused submission counts nothing, and the second of two
    // responses for the last place is rolled back.
    const t = await one<{ responses: number }>(tx, sql`
      INSERT INTO form_tally (view_id, workspace_id, responses, last_at) VALUES (${view.id}, ${actor.principal.workspaceId}, 1, now())
      ON CONFLICT (view_id) DO UPDATE SET responses = form_tally.responses + 1, last_at = now() RETURNING responses`);
    if (settings.maxResponses && t!.responses > settings.maxResponses)
      throw closedRefusal(settings.closedMessage ?? "This form has had all the responses it can take.");
  }
  return rec;
}

/** Of a board they can read. */
export async function submitForm(actor: Actor, input: { board: string; view: string } & FormSubmission): Promise<UiState<{ id: Id; displayId: string }>> {
  try {
    const rec = await withCommandTx(async (tx) => {
      const view = await formView(tx, actor, input.board, input.view);
      return create(tx, actor, input.board, view, input, `form:${view.id}`);
    });
    return { ok: true, data: { id: rec.id, displayId: rec.displayId } };
  } catch (e) {
    return toUiError(e);
  }
}

async function boardTypeId(tx: Tx, v: BoardView): Promise<Id> {
  return (await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM board WHERE id = ${v.boardId}`))!.object_type_id;
}

function requirePublisher(actor: Actor): void {
  if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
  requireCapability(actor, "config.approve");
}

/** A link frames nowhere until its admin names the sites allowed to frame it, or chooses any site. */
export interface FormLinkInfo { token: string; embedOrigins: string[]; embedAny: boolean }

async function liveLinkOf(tx: Tx, viewId: Id | null): Promise<FormLinkInfo | null> {
  if (!viewId) return null;
  const r = await one<{ token: string; embed_origins: string[]; embed_any: boolean }>(tx, sql`
    SELECT token, embed_origins, embed_any FROM form_link WHERE view_id = ${viewId} AND revoked_at IS NULL`);
  return r ? { token: r.token, embedOrigins: r.embed_origins, embedAny: r.embed_any } : null;
}

/** Admins only; null when there is none. */
export async function formLinkInfo(tx: Tx, actor: Actor, board: string, view: string): Promise<FormLinkInfo | null> {
  if (!capabilitiesOf(actor).has("config.approve")) return null;
  return liveLinkOf(tx, (await formView(tx, actor, board, view)).id);
}

/** Only questions the publisher can still answer. */
function canShareQuestions(scope: AccessScope, defs: ObjectTypeDef, fields: string[]): boolean {
  return fields.every((key) => {
    const f = defs.fields.find((field) => field.key === key && !field.archivedAt);
    return !!f && !f.isUnique && (FORM_FIELD_TYPES as readonly string[]).includes(f.type)
      && !scope.rules.hidden.has(f.id) && !scope.rules.readOnly.has(f.id);
  });
}

/** The publisher must be able to create on the board now. A replacement keeps the embed options. */
export async function publishForm(actor: Actor, input: { board: string; view: string }): Promise<UiState<{ token: string }>> {
  try {
    const token = await withCommandTx(async (tx) => {
      requirePublisher(actor);
      const v = await formView(tx, actor, input.board, input.view);
      const scope = await loadAccessScope(tx, actor);
      const preset = scope.grants.get(v.boardId)?.preset ?? null;
      if (preset !== "edit_all" && preset !== "edit_content") throw new DomainError("forbidden", "You can't add records to this board, so you can't publish its form.");
      const defs = await loadTypeDefs(tx, await boardTypeId(tx, v));
      const unique = defs.fields.filter((f) => f.isUnique && v.definition.form!.fields.includes(f.key));
      if (unique.length) throw invalid(`A public form can't ask ${unique.map((f) => f.name).join(", ")}: a unique field would tell strangers which values are taken.`);
      if (!canShareQuestions(scope, defs, v.definition.form!.fields)) throw invalid("You can only publish a form when you can answer every question on it.");
      const old = await liveLinkOf(tx, v.id);
      await tx.execute(sql`UPDATE form_link SET revoked_at = now() WHERE view_id = ${v.id} AND revoked_at IS NULL`);
      const t = randomBytes(24).toString("base64url");
      await tx.execute(sql`
        INSERT INTO form_link (id, workspace_id, view_id, token, published_by, embed_origins, embed_any)
        VALUES (${newId()}, ${actor.principal.workspaceId}, ${v.id}, ${t}, ${actor.principal.id}, ${textArray(old?.embedOrigins ?? [])}, ${old?.embedAny ?? false})`);
      return t;
    });
    return { ok: true, data: { token } };
  } catch (e) {
    return toUiError(e);
  }
}

export async function unpublishForm(actor: Actor, input: { board: string; view: string }): Promise<UiState<null>> {
  try {
    await withCommandTx(async (tx) => {
      requirePublisher(actor);
      const v = await formView(tx, actor, input.board, input.view);
      await tx.execute(sql`UPDATE form_link SET revoked_at = now() WHERE view_id = ${v.id} AND revoked_at IS NULL`);
    });
    return { ok: true, data: null };
  } catch (e) {
    return toUiError(e);
  }
}

/** Only a recently signed-in manager: it decides where a respondent may be redirected. */
export async function saveFormRedirectOrigins(tx: Tx, actor: Actor, raw: string[]) {
  requireUiApproval(actor);
  const origins = new Set<string>();
  for (const s of raw) {
    const origin = embedOrigin(s);
    if (!origin || !origin.startsWith("https://")) throw invalid("Use an HTTPS site address without a path, like https://example.com.");
    origins.add(origin);
  }
  if (origins.size > 20) throw invalid("Choose up to 20 sites for form redirects.");
  await tx.execute(sql`UPDATE workspace SET form_redirect_origins = ${textArray([...origins])} WHERE id = ${actor.principal.workspaceId}`);
}

const textArray = (xs: string[]) => (xs.length ? sql`ARRAY[${sql.join(xs.map((x) => sql`${x}`), sql`, `)}]::text[]` : sql`'{}'::text[]`);

/** Up to 10 https origins (http only on localhost), deduplicated; anything else is refused by name. */
export function embedOriginsOf(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const o of raw) {
    if (!o.trim()) continue;
    const c = embedOrigin(o);
    if (!c) throw invalid(`"${o.slice(0, 100)}" isn't a site address like https://example.com.`);
    if (!out.includes(c)) out.push(c);
  }
  if (out.length > 10) throw invalid("A link can be embedded on up to 10 sites.");
  return out;
}

/** None (the default), these, or any. Admins, in the app. */
export async function setFormEmbed(actor: Actor, input: { board: string; view: string; embedOrigins: string[]; embedAny: boolean }): Promise<UiState<FormLinkInfo>> {
  try {
    const info = await withCommandTx(async (tx) => {
      requirePublisher(actor);
      const v = await formView(tx, actor, input.board, input.view);
      const origins = input.embedAny ? [] : embedOriginsOf(input.embedOrigins);
      const r = await one<{ id: Id }>(tx, sql`
        UPDATE form_link SET embed_origins = ${textArray(origins)}, embed_any = ${input.embedAny}
        WHERE view_id = ${v.id} AND revoked_at IS NULL RETURNING id`);
      if (!r) throw notFound("link");
      return (await liveLinkOf(tx, v.id))!;
    });
    return { ok: true, data: info };
  } catch (e) {
    return toUiError(e);
  }
}

interface LinkRow {
  id: Id; view_id: Id; view_key: string; published_by: Id; board_key: string; kind: string; definition: BoardView["definition"];
  board_id: Id; object_type_id: Id; workspace_id: Id; embed_origins: string[]; embed_any: boolean;
}

async function liveLink(tx: Tx, token: string): Promise<(LinkRow & { publisher: Actor; defs: ObjectTypeDef }) | null> {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
  const r = await one<LinkRow>(tx, sql`
    SELECT l.id, l.view_id, v.key AS view_key, l.published_by, b.key AS board_key, v.kind, v.definition, b.id AS board_id, b.object_type_id, b.workspace_id,
           l.embed_origins, l.embed_any
    FROM form_link l JOIN board_view v ON v.id = l.view_id JOIN board b ON b.id = v.board_id
    WHERE l.token = ${token} AND l.revoked_at IS NULL AND v.archived_at IS NULL AND b.archived_at IS NULL`);
  if (!r || r.kind !== "form" || !r.definition?.form) return null;
  // Recheck the same grant used to publish, before showing any question or accepting any response.
  const publisher = await loadActor(tx, r.published_by, { channel: "ui" });
  if (publisher.principal.deactivatedAt) return null;
  const scope = await loadAccessScope(tx, publisher);
  const preset = scope.grants.get(r.board_id)?.preset;
  if (preset !== "edit_all" && preset !== "edit_content") return null;
  const defs = await loadTypeDefs(tx, r.object_type_id);
  if (!canShareQuestions(scope, defs, r.definition.form.fields)) return null;
  return { ...r, publisher, defs };
}

/** The browser gets where the form goes next, never the list it was checked against. */
function publicSettings(settings: FormSettings): FormSettings {
  const { redirect: _r, maxResponses: _m, closesAt: _c, closedMessage: _w, ...rest } = settings;
  return rest;
}

/**
 * The form's own settings and fields, nothing else. null = unknown, revoked, or an embed the link doesn't
 * allow. `params`: for the answers a link fills in. A closed form still loads, saying so.
 */
export async function loadPublicForm(token: string, params: Readonly<Record<string, string | string[] | undefined>> = {}, opts: { embed?: boolean } = {}): Promise<PublicForm | null> {
  const loaded = await withReadSnapshot(async (tx) => {
    const link = await liveLink(tx, token);
    if (!link) return null;
    if (opts.embed && !link.embed_any && !link.embed_origins.length) return null;
    const defs = link.defs;
    const settings = link.definition.form!;
    const data = formData(defs, { definition: link.definition, name: "form" } as BoardView);
    const closed = await formClosedWords(tx, { id: link.view_id }, settings, link.workspace_id);
    const redirectTo = settings.redirect && redirectAllowed(settings.redirect, await formRedirectOrigins(tx, link.workspace_id)) ? settings.redirect : null;
    const form: PublicForm = {
      ...data, settings: publicSettings(settings), prefill: prefillFrom(data, params), closed, redirectTo,
      // Drop defaults, validation rules, storage identifiers, inactive choices and internal notes.
      fields: data.fields.map(({ key, name, type, required, options }) => ({
        key, name: settings.labels?.[key] ?? name, type, required,
        options: {
          ...(type === "currency" ? { currency: options.currency } : {}),
          ...(options.choices ? { choices: options.choices.filter((c) => !c.archived).map(({ id, label, colour }) => ({ id, label, colour })) } : {}),
        },
      })),
      workspaceId: link.workspace_id, weekStart: await readWeekStart(tx, link.workspace_id),
    };
    return { form, linkId: link.id };
  });
  if (!loaded) return null;
  // At most one write per link per 10 minutes.
  await withCommandTx((tx) => tx.execute(sql`
    UPDATE form_link SET last_opened_at = now()
    WHERE id = ${loaded.linkId} AND (last_opened_at IS NULL OR last_opened_at < now() - interval '10 minutes')`));
  return loaded.form;
}

/** `board` and `view` are null on a board the admin can't read. */
export interface AdminFormLinkRow {
  id: Id; board: { key: string; name: string } | null; view: string | null; createdBy: string; createdAt: string;
  embedded: boolean; lastOpenedAt: string | null; responses: number; closed: boolean;
}

const adminOnly = (actor: Actor) => {
  if (actor.channel !== "ui" || actor.principal.kind !== "member" || actor.principal.role !== "admin" || actor.principal.deactivatedAt)
    throw new DomainError("forbidden", "Only a manager can see the workspace's public links.");
};

export async function listFormLinks(tx: Tx, actor: Actor): Promise<AdminFormLinkRow[]> {
  adminOnly(actor);
  const scope = await loadAccessScope(tx, actor);
  const r = await rows<{ id: Id; board_id: Id; view_id: Id; view_name: string; definition: BoardView["definition"]; created_at: unknown; creator: string;
    embed_origins: string[]; embed_any: boolean; last_opened_at: unknown; responses: number | null }>(tx, sql`
    SELECT l.id, v.board_id, v.id AS view_id, v.name AS view_name, v.definition, l.created_at, p.name AS creator, l.embed_origins, l.embed_any,
           l.last_opened_at, t.responses
    FROM form_link l JOIN board_view v ON v.id = l.view_id JOIN principal p ON p.id = l.published_by
    LEFT JOIN form_tally t ON t.view_id = v.id
    WHERE l.workspace_id = ${actor.principal.workspaceId} AND l.revoked_at IS NULL AND v.archived_at IS NULL AND EXISTS (SELECT 1 FROM board b WHERE b.id = v.board_id AND b.archived_at IS NULL)
    ORDER BY l.created_at DESC`);
  const now = new Date();
  return r.map((x) => {
    const b = scope.grants.has(x.board_id) ? scope.boards.get(x.board_id) : undefined;
    return {
      id: x.id, board: b ? { key: b.key, name: b.name } : null, view: b ? x.view_name : null, createdBy: x.creator,
      createdAt: toDate(x.created_at)!.toISOString(), embedded: x.embed_any || x.embed_origins.length > 0,
      lastOpenedAt: toDate(x.last_opened_at)?.toISOString() ?? null, responses: x.responses ?? 0,
      closed: !!x.definition?.form && !!formClosed(x.definition.form, x.responses ?? 0, now),
    };
  });
}

/** By id: a private board's link is revocable without its name. */
export async function revokeFormLink(tx: Tx, actor: Actor, input: { linkId: Id }): Promise<void> {
  adminOnly(actor);
  const r = await one<{ id: Id }>(tx, sql`
    UPDATE form_link SET revoked_at = now() WHERE id = ${input.linkId}::uuid AND workspace_id = ${actor.principal.workspaceId} AND revoked_at IS NULL RETURNING id`);
  if (!r) throw notFound("link");
}

/** As its publisher. Answers only ok / a refusal. */
/**
 * Before any database work, per client IP (across forms) and per form link. In-process buckets: right for
 * the single app container.
 */
export const PUBLIC_FORM_LIMITS = {
  perIp: { max: 20, windowMs: 10 * 60_000 },
  perForm: { max: 200, windowMs: 60 * 60_000 },
} as const;
const TOO_MANY = "Too many responses have been sent just now. Please try again in a few minutes.";

export async function submitPublicForm(token: string, input: FormSubmission, from: { ip?: string } = {}): Promise<UiState<{ redirectTo: string } | null>> {
  if (!rateLimit("sechura.form.ip", from.ip ?? "unknown", PUBLIC_FORM_LIMITS.perIp)
    || !rateLimit("sechura.form.link", token, PUBLIC_FORM_LIMITS.perForm)) return { error: TOO_MANY, code: "rate_limited" };
  try {
    const redirectTo = await withCommandTx(async (tx) => {
      const link = await liveLink(tx, token);
      if (!link) throw new DomainError("not_found", CLOSED);
      const publisher = link.publisher;
      const view = await formView(tx, publisher, link.board_key, link.view_key);
      await create(tx, publisher, link.board_key, view, input, `form:${view.id}:public`);
      const url = view.definition.form?.redirect;
      return url && redirectAllowed(url, await formRedirectOrigins(tx, link.workspace_id)) ? url : null;
    });
    return { ok: true, data: redirectTo ? { redirectTo } : null };
  } catch (e) {
    const ui = toUiError(e);
    // The publisher's access is not the submitter's business: any access refusal reads as "closed".
    if (ui.code === "forbidden" || ui.code === "not_found") return { error: CLOSED, code: "not_found" };
    // A clash on a unique field would tell a stranger that the value exists.
    if (ui.code === "unique_violation") return { error: "That response couldn't be accepted.", code: "validation" };
    // Only two details reach the stranger: that the form closed, or which of its own questions needs an
    // answer.
    const d = ui.details;
    const details = d?.closed === true ? { closed: true } : typeof d?.field === "string" && input.values && Object.hasOwn(input.values, d.field) ? { field: d.field } : undefined;
    return { error: ui.error, code: ui.code, ...(details ? { details } : {}) };
  }
}
