import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import type { Actor } from "@/lib/access/actor";
import { requireCapability, requireUiApproval } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";

/**
 * Secrets are boxed at rest with APP_SECRET and shown once. Creating, rotating or disabling an endpoint
 * lets outsiders start automations, so it needs an admin in the app with a recent sign-in.
 */

const box = createSecretbox({ secret: () => env().APP_SECRET, salt: "work.inbound.v1" });
export const sealSecret = (s: string) => box.encryptSecret(s);
export const openSecret = (b: string) => box.decryptSecret(b);

const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "invalid_key");
const NAME = z.string().trim().min(1).max(200);

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString("base64")}`;

export interface EndpointRow {
  id: Id; workspace_id: Id; kind: "webhook" | "mailbox"; key: string; name: string; secret_box: string | null;
  config: Record<string, unknown>; disabled_at: unknown; created_at: unknown;
}

export interface EndpointView { id: Id; kind: "webhook" | "mailbox"; key: string; name: string; enabled: boolean; url: string | null; config: Record<string, unknown> }

export const endpointView = (r: EndpointRow): EndpointView => ({
  id: r.id, kind: r.kind, key: r.key, name: r.name, enabled: !r.disabled_at,
  url: r.kind === "webhook" ? `${env().BASE_URL}/api/inbound/webhooks/${r.id}`
    : env().EMAIL_INTAKE === "mailgun" ? `${env().BASE_URL}/api/inbound/email/mailgun/${r.id}` : null,
  config: r.config, // Never holds a secret: the IMAP password is boxed in secret_box
});

const ImapConfig = z.object({
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(993),
  secure: z.boolean().default(true),
  user: z.string().min(1).max(320),
  password: z.string().min(1).max(1000),
}).strict();

export const CreateEndpointInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("webhook"), key: KEY, name: NAME }).strict(),
  z.object({ kind: z.literal("mailbox"), key: KEY, name: NAME, imap: ImapConfig.optional() }).strict(),
]);

/** A webhook endpoint's secret is returned here once, never again. */
export async function createEndpoint(tx: Tx, actor: Actor, input: unknown): Promise<{ endpoint: EndpointView; secret: string | null }> {
  requireUiApproval(actor);
  const p = CreateEndpointInput.safeParse(input);
  if (!p.success) throw new DomainError("validation", "Check the endpoint's details.", { issues: p.error.issues });
  const v = p.data;
  const id = newId();
  let secret: string | null = null;
  let secretBox: string | null = null;
  let config: Record<string, unknown> = {};
  if (v.kind === "webhook") {
    secret = newWebhookSecret();
    secretBox = sealSecret(secret);
  } else if (v.imap) {
    const { password, ...rest } = v.imap;
    secretBox = sealSecret(password);
    config = { imap: rest };
  }
  const r = await rows<EndpointRow>(tx, sql`
    INSERT INTO inbound_endpoint (id, workspace_id, kind, key, name, secret_box, config, created_by)
    VALUES (${id}, ${actor.principal.workspaceId}, ${v.kind}, ${v.key}, ${v.name}, ${secretBox}, ${JSON.stringify(config)}::jsonb, ${actor.principal.id})
    ON CONFLICT (workspace_id, kind, key) DO NOTHING RETURNING *`);
  if (!r.length) throw new DomainError("unique_violation", `There's already a ${v.kind} called "${v.key}".`);
  return { endpoint: endpointView(r[0]!), secret };
}

async function ownEndpoint(tx: Tx, actor: Actor, id: Id): Promise<EndpointRow> {
  if (!isUuid(id)) throw notFound("endpoint");
  const r = await one<EndpointRow>(tx, sql`
    SELECT * FROM inbound_endpoint WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId} FOR UPDATE`);
  if (!r) throw notFound("endpoint");
  return r;
}

/** The old one stops working at once. */
export async function rotateEndpointSecret(tx: Tx, actor: Actor, id: Id): Promise<{ secret: string }> {
  requireUiApproval(actor);
  const r = await ownEndpoint(tx, actor, id);
  if (r.kind !== "webhook") throw new DomainError("validation", "Only a webhook endpoint has a secret to rotate.");
  const secret = newWebhookSecret();
  await tx.execute(sql`UPDATE inbound_endpoint SET secret_box = ${sealSecret(secret)} WHERE id = ${id}`);
  return { secret };
}

export async function setEndpointEnabled(tx: Tx, actor: Actor, id: Id, enabled: boolean): Promise<EndpointView> {
  requireUiApproval(actor);
  await ownEndpoint(tx, actor, id);
  const r = await one<EndpointRow>(tx, sql`
    UPDATE inbound_endpoint SET disabled_at = ${enabled ? null : sql`now()`} WHERE id = ${id} RETURNING *`);
  return endpointView(r!);
}

/**
 * Each call_webhook DESTINATION (URL origin) signs with its own key derived from the master, so one
 * receiver can't mint deliveries another accepts. Rotating the master rotates them all.
 */
async function masterSecretOf(tx: Tx, workspaceId: Id): Promise<string> {
  await tx.execute(sql`
    INSERT INTO webhook_signing_secret (workspace_id, secret_box) VALUES (${workspaceId}, ${sealSecret(newWebhookSecret())})
    ON CONFLICT (workspace_id) DO NOTHING`);
  const r = await one<{ secret_box: string }>(tx, sql`SELECT secret_box FROM webhook_signing_secret WHERE workspace_id = ${workspaceId}`);
  return openSecret(r!.secret_box);
}

/** Scheme, host and port. */
export function destinationOrigin(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new DomainError("validation", "That isn't a valid URL.");
  }
  return `${u.protocol}//${u.hostname.replace(/\.+$/, "")}${u.port ? `:${u.port}` : ""}`;
}

const derive = (master: string, origin: string) =>
  `whsec_${createHmac("sha256", Buffer.from(master.replace(/^whsec_/, ""), "base64")).update(`sechura.call_webhook.v1\n${origin}`).digest("base64")}`;

/** Created on first use. Internal: adapters only. */
export async function signingSecretFor(tx: Tx, workspaceId: Id, url: string): Promise<string> {
  return derive(await masterSecretOf(tx, workspaceId), destinationOrigin(url));
}

/** For the receiver at `url` and nobody else's deliveries. Admin in the app only. */
export async function revealSigningSecret(tx: Tx, actor: Actor, url: string): Promise<{ origin: string; secret: string }> {
  requireUiApproval(actor);
  const origin = destinationOrigin(url);
  return { origin, secret: derive(await masterSecretOf(tx, actor.principal.workspaceId), origin) };
}

/** Every destination's secret changes at once. */
export async function rotateSigningSecret(tx: Tx, actor: Actor): Promise<void> {
  requireUiApproval(actor);
  await tx.execute(sql`
    INSERT INTO webhook_signing_secret (workspace_id, secret_box) VALUES (${actor.principal.workspaceId}, ${sealSecret(newWebhookSecret())})
    ON CONFLICT (workspace_id) DO UPDATE SET secret_box = EXCLUDED.secret_box, created_at = now()`);
}

export const CreateEmailTemplateInput = z.object({
  key: KEY, name: NAME,
  subject: z.string().trim().min(1).max(500),
  body: z.string().min(1).max(20_000),
}).strict();

export interface EmailTemplateRow { id: Id; workspace_id: Id; key: string; name: string; subject: string; body: string; archived_at: unknown }

export async function createEmailTemplate(tx: Tx, actor: Actor, input: unknown): Promise<{ id: Id; key: string }> {
  requireCapability(actor, "config.approve");
  const p = CreateEmailTemplateInput.safeParse(input);
  if (!p.success) throw new DomainError("validation", "Check the template.", { issues: p.error.issues });
  const id = newId();
  const r = await rows(tx, sql`
    INSERT INTO email_template (id, workspace_id, key, name, subject, body, created_by)
    VALUES (${id}, ${actor.principal.workspaceId}, ${p.data.key}, ${p.data.name}, ${p.data.subject}, ${p.data.body}, ${actor.principal.id})
    ON CONFLICT (workspace_id, key) DO NOTHING RETURNING id`);
  if (!r.length) throw new DomainError("unique_violation", `There's already a template called "${p.data.key}".`);
  return { id, key: p.data.key };
}

export async function emailTemplate(tx: Tx, workspaceId: Id, id: Id): Promise<EmailTemplateRow | undefined> {
  if (!isUuid(id)) return undefined;
  return one<EmailTemplateRow>(tx, sql`
    SELECT * FROM email_template WHERE id = ${id} AND workspace_id = ${workspaceId} AND archived_at IS NULL`);
}
