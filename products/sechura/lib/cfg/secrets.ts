import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf, requireCapability, requireUiApproval } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import {
  createEndpoint, endpointView, openSecret, revealSigningSecret, rotateEndpointSecret, rotateSigningSecret, sealSecret, setEndpointEnabled,
  type EndpointRow, type EndpointView,
} from "@/lib/inbound/endpoints";

/**
 * Secrets are boxed with APP_SECRET and never come back in a read. One leaves the server only by the
 * explicit actions below, each an admin in the app with a recent sign-in, and each writes a
 * `secret_access` row in the same transaction.
 */

export type SecretAction = "reveal" | "rotate" | "set" | "create";
export type SecretKind = "outbound_destination" | "outbound_master" | "webhook_endpoint" | "mailbox_password" | "mailgun_key"
  /** An agent's webhook signing secret; the subject is the agent's id. */
  | "agent_webhook";

async function audit(tx: Tx, actor: Actor, action: SecretAction, kind: SecretKind, subject: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO secret_access (id, workspace_id, actor_id, channel, action, subject_kind, subject)
    VALUES (${newId()}, ${actor.principal.workspaceId}, ${actor.principal.id}, ${actor.channel}, ${action}, ${kind}, ${subject.slice(0, 300)})`);
}

/** What call_webhook signs deliveries to `url` with, for that receiver's operator. Audited. */
export async function revealDestinationSecret(tx: Tx, actor: Actor, url: string): Promise<{ origin: string; secret: string }> {
  const r = await revealSigningSecret(tx, actor, url); // requireUiApproval inside
  await audit(tx, actor, "reveal", "outbound_destination", r.origin);
  return r;
}

/** Every destination's key changes at once. Audited; shows nothing. */
export async function rotateOutboundSecret(tx: Tx, actor: Actor): Promise<void> {
  await rotateSigningSecret(tx, actor);
  await audit(tx, actor, "rotate", "outbound_master", "workspace");
}

/** A webhook's secret is shown once, here; a mailbox's IMAP password is stored, never shown. Audited. */
export async function createInboundEndpoint(tx: Tx, actor: Actor, input: unknown): Promise<{ endpoint: EndpointView; secret: string | null }> {
  const r = await createEndpoint(tx, actor, input);
  if (r.endpoint.kind === "webhook") await audit(tx, actor, "create", "webhook_endpoint", r.endpoint.id);
  else if ((input as { imap?: unknown } | null)?.imap) await audit(tx, actor, "set", "mailbox_password", r.endpoint.id);
  return r;
}

/** A new webhook secret, shown once; the old one stops working at once. Audited. */
export async function rotateInboundSecret(tx: Tx, actor: Actor, endpointId: Id): Promise<{ secret: string }> {
  const r = await rotateEndpointSecret(tx, actor, endpointId);
  await audit(tx, actor, "rotate", "webhook_endpoint", endpointId);
  return r;
}

export { setEndpointEnabled };

const MailboxUpdate = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  /**
   * A missing or empty password keeps the stored one while host, port, TLS and user are unchanged. null: no
   * IMAP (Mailgun only).
   */
  imap: z.object({
    host: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65535).default(993),
    secure: z.boolean().default(true),
    user: z.string().min(1).max(320),
    password: z.string().max(1000).optional(),
  }).strict().nullable().optional(),
}).strict();

/** The password is written only when a new one is given (audited); it is never read back. */
export async function updateMailbox(tx: Tx, actor: Actor, endpointId: unknown, input: unknown): Promise<EndpointView> {
  requireUiApproval(actor);
  if (!isUuid(endpointId)) throw notFound("endpoint");
  const p = MailboxUpdate.safeParse(input);
  if (!p.success) throw new DomainError("validation", "Check the mailbox's details.", { issues: p.error.issues });
  const ep = await one<EndpointRow>(tx, sql`
    SELECT * FROM inbound_endpoint WHERE id = ${endpointId} AND workspace_id = ${actor.principal.workspaceId} AND kind = 'mailbox' FOR UPDATE`);
  if (!ep) throw notFound("endpoint");
  const v = p.data;
  let config = ep.config;
  let secretBox = ep.secret_box;
  let passwordSet = false;
  if (v.imap === null) {
    config = {};
    secretBox = null;
  } else if (v.imap) {
    const { password, ...rest } = v.imap;
    // The stored password is kept only while it would go to the same account the same way: otherwise a blank
    // password sends it to a new host, or in clear text, unaudited.
    const prev = (ep.config as { imap?: { host?: string; port?: number; secure?: boolean; user?: string } }).imap;
    const sameAccount = !!prev && prev.host?.toLowerCase() === rest.host.toLowerCase() && prev.port === rest.port
      && prev.secure === rest.secure && prev.user === rest.user;
    if (password) { secretBox = sealSecret(password); passwordSet = true; }
    else if (!sameAccount) secretBox = null;
    if (!secretBox) throw new DomainError("validation", "Give the mailbox's password: the stored one is kept only while the host, port, TLS and user stay the same.", { field: "password" });
    config = { imap: rest };
  }
  await tx.execute(sql`
    UPDATE inbound_endpoint SET name = ${v.name ?? ep.name}, config = ${JSON.stringify(config)}::jsonb, secret_box = ${secretBox}
    WHERE id = ${ep.id}`);
  // The IMAP cursor is kept: another account answers with another UIDVALIDITY, which intake treats as a
  // renumbering.
  if (passwordSet) await audit(tx, actor, "set", "mailbox_password", ep.id);
  const r = (await rows<EndpointRow>(tx, sql`SELECT * FROM inbound_endpoint WHERE id = ${ep.id}`))[0]!;
  return endpointView(r);
}

export interface MailgunKeyStatus { intake: "imap" | "mailgun" | "off"; source: "app" | "environment" | null; updatedAt: Date | null }

/** Never the key itself. Admins only. */
export async function mailgunKeyStatus(tx: Tx, actor: Actor): Promise<MailgunKeyStatus> {
  requireCapability(actor, "config.approve");
  const s = await one<{ set: boolean; updated_at: unknown }>(tx, sql`
    SELECT mailgun_key_box IS NOT NULL AS set, updated_at FROM inbound_setting WHERE workspace_id = ${actor.principal.workspaceId}`);
  return {
    intake: env().EMAIL_INTAKE,
    source: s?.set ? "app" : env().MAILGUN_WEBHOOK_SIGNING_KEY ? "environment" : null,
    updatedAt: s?.set ? toDate(s.updated_at) : null,
  };
}

/** Stores (or, with null, clears) the key Mailgun signs inbound routes with. Audited; never shown again. */
export async function setMailgunKey(tx: Tx, actor: Actor, key: string | null): Promise<void> {
  requireUiApproval(actor);
  if (key !== null && (typeof key !== "string" || key.trim().length < 16 || key.length > 500)) {
    throw new DomainError("validation", "That doesn't look like a Mailgun webhook signing key.", { field: "key" });
  }
  await tx.execute(sql`
    INSERT INTO inbound_setting (workspace_id, mailgun_key_box, updated_by, updated_at)
    VALUES (${actor.principal.workspaceId}, ${key === null ? null : sealSecret(key.trim())}, ${actor.principal.id}, now())
    ON CONFLICT (workspace_id) DO UPDATE SET mailgun_key_box = EXCLUDED.mailgun_key_box, updated_by = EXCLUDED.updated_by, updated_at = now()`);
  await audit(tx, actor, "set", "mailgun_key", "workspace");
}

/** The stored key (with its workspace), else the environment's. Only lib/inbound/email/mailgun.ts uses it. */
export async function mailgunVerifyKey(tx: Tx): Promise<{ key: string; workspaceId: Id | null } | null> {
  const s = await one<{ workspace_id: Id; box: string }>(tx, sql`
    SELECT workspace_id, mailgun_key_box AS box FROM inbound_setting WHERE mailgun_key_box IS NOT NULL ORDER BY updated_at DESC LIMIT 1`);
  if (s) return { key: openSecret(s.box), workspaceId: s.workspace_id };
  const k = env().MAILGUN_WEBHOOK_SIGNING_KEY;
  return k ? { key: k, workspaceId: null } : null;
}

export interface SecretAccessView { at: Date; actor: string; channel: string; action: SecretAction; kind: SecretKind; subject: string }

/** Admins only; anyone else gets an empty list. */
export async function listSecretAccess(tx: Tx, actor: Actor, opts: { limit?: number } = {}): Promise<SecretAccessView[]> {
  if (!capabilitiesOf(actor).has("config.approve")) return [];
  const r = await rows<{ at: unknown; actor: string; channel: string; action: SecretAction; subject_kind: SecretKind; subject: string }>(tx, sql`
    SELECT s.at, COALESCE(p.email, p.name) AS actor, s.channel, s.action, s.subject_kind, s.subject
    FROM secret_access s JOIN principal p ON p.id = s.actor_id
    WHERE s.workspace_id = ${actor.principal.workspaceId} ORDER BY s.at DESC, s.id DESC LIMIT ${Math.min(Math.max(opts.limit ?? 50, 1), 200)}`);
  return r.map((x) => ({ at: toDate(x.at)!, actor: x.actor, channel: x.channel, action: x.action, kind: x.subject_kind, subject: x.subject }));
}

export interface EmailTemplateView { id: Id; key: string; name: string; subject: string; body: string; createdAt: Date }

/** For people who may propose configuration. */
export async function listEmailTemplates(tx: Tx, actor: Actor): Promise<EmailTemplateView[]> {
  requireCapability(actor, "config.propose");
  const r = await rows<{ id: Id; key: string; name: string; subject: string; body: string; created_at: unknown }>(tx, sql`
    SELECT id, key, name, subject, body, created_at FROM email_template
    WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL ORDER BY lower(name), id`);
  return r.map((x) => ({ id: x.id, key: x.key, name: x.name, subject: x.subject, body: x.body, createdAt: toDate(x.created_at)! }));
}

/** IMAP settings minus the password, which only says whether one is stored. Admins only. */
export async function listInboundEndpoints(tx: Tx, actor: Actor): Promise<Array<EndpointView & { hasSecret: boolean }>> {
  requireCapability(actor, "config.approve");
  const r = await rows<EndpointRow>(tx, sql`
    SELECT * FROM inbound_endpoint WHERE workspace_id = ${actor.principal.workspaceId} ORDER BY kind, key`);
  return r.map((x) => ({ ...endpointView(x), hasSecret: x.secret_box !== null }));
}
