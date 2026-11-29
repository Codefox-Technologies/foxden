import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { env, features, microsoftMailConfig } from "@/config/env";
import { db } from "@/db/client";
import * as google from "@/modules/integrations/google/service";
import { GoogleNotConnected } from "@/modules/integrations/google/types";
import { MicrosoftNotConnected } from "@/modules/integrations/microsoft/connection";
import * as microsoft from "@/modules/integrations/microsoft/service";
import type { PanelProvider } from "./panel-core";
import { authorizeUrl as googleAuthorizeUrl } from "@/modules/integrations/google/oauth";
import { connectionStatus as googleConnectionStatus } from "@/modules/integrations/google/connection";
import { MOCK_SELF_EMAIL } from "@/modules/integrations/google/mock";
import { authorizeUrl as microsoftAuthorizeUrl } from "@/modules/integrations/microsoft/oauth";
import { connectionStatus as microsoftConnectionStatus } from "@/modules/integrations/microsoft/connection";

/** The record panel over Gmail and Google Calendar. */
export const googlePanel: PanelProvider = {
  enabled: () => features.google(),
  offError: "google off",
  searchMessages: (tx, userId, opts) => google.searchMessages(tx, userId, opts),
  searchEvents: (tx, userId, opts) => google.searchEvents(tx, userId, opts),
  relationshipSignals: (tx, userId, key, people) => google.relationshipSignals(tx, userId, key, people),
  hasDirectory: () => env().GOOGLE_PROVIDER === "google",
  importContactPhotos: (tx, userId) => google.importContactPhotos(tx, userId),
  isNotConnected: (err) => err instanceof GoogleNotConnected,
  importSource: "gmail-import",
  importCause: "Gmail import",
  idPrefix: "gmail",
  messageIdField: "gmailMessageId",
};

/** The record panel over Outlook mail and calendar (Microsoft 365). */
export const microsoftPanel: PanelProvider = {
  enabled: () => features.microsoft(),
  offError: "microsoft off",
  searchMessages: (tx, userId, opts) => microsoft.searchMessages(tx, userId, opts),
  searchEvents: (tx, userId, opts) => microsoft.searchEvents(tx, userId, opts),
  relationshipSignals: (tx, userId, key, people) => microsoft.relationshipSignals(tx, userId, key, people),
  hasDirectory: () => env().MICROSOFT_PROVIDER === "microsoft",
  importContactPhotos: (tx, userId) => microsoft.importContactPhotos(tx, userId),
  isNotConnected: (err) => err instanceof MicrosoftNotConnected,
  importSource: "outlook-import",
  importCause: "Outlook import",
  idPrefix: "outlook",
  messageIdField: "outlookMessageId",
};

/** Why an import found nothing: a mock with no directory, or a grant from before photos were asked for. */
export type PhotoNote = "no_directory" | "reconnect";

/** Fill contact photos from one provider's directory, as the person asking. */
export async function importPhotos(p: PanelProvider, userId: string): Promise<{ updated: number; note?: PhotoNote } | "not_connected"> {
  if (!p.hasDirectory()) return { updated: 0, note: "no_directory" };
  try {
    return { updated: await db.transaction((tx) => p.importContactPhotos(tx, userId)) };
  } catch (err) {
    if (p.isNotConnected(err)) return "not_connected";
    if (err instanceof ProviderApiError && err.kind === "forbidden") return { updated: 0, note: "reconnect" };
    throw err;
  }
}

/**
 * Directory photos from whichever of the caller's mailboxes are connected, for
 * `fill_contact_photos`. `connected: false` when neither is.
 */
export async function importPhotosFromConnected(userId: string): Promise<{ updated: number; connected: boolean; note?: PhotoNote }> {
  const out: { updated: number; connected: boolean; note?: PhotoNote } = { updated: 0, connected: false };
  for (const p of [googlePanel, microsoftPanel]) {
    if (!p.enabled()) continue;
    const result = await importPhotos(p, userId);
    if (result === "not_connected") continue;
    out.connected = true;
    out.updated += result.updated;
    out.note ??= result.note;
  }
  return out;
}

export type MailboxProvider = "google" | "microsoft";

/**
 * Whether the person's own mailbox is connected, as `/api/integrations/<provider>/status`
 * answers it and the mailbox MCP tools read it: off, a mock, or the real grant's account.
 */
export async function mailboxStatus(provider: MailboxProvider, userId: string) {
  const configured = provider === "google" ? env().GOOGLE_PROVIDER : env().MICROSOFT_PROVIDER;
  const on = provider === "google" ? features.google() : features.microsoft();
  if (!on) return { enabled: false, provider: configured, connected: false, accountEmail: null };
  if (configured === "mock") return { enabled: true, provider: configured, connected: true, accountEmail: `${MOCK_SELF_EMAIL} (mock)` };
  const status = provider === "google" ? await googleConnectionStatus(db, userId) : await microsoftConnectionStatus(db, userId);
  return { enabled: true, provider: configured, ...status };
}

/**
 * Where the person goes to connect their own mailbox (the provider's consent page), as
 * `/api/integrations/<provider>/connect` redirects to it; a refusal in words when this
 * instance cannot connect one.
 */
export function mailboxConnectUrl(provider: MailboxProvider, userId: string): { ok: true; url: string } | { ok: false; error: string } {
  if (provider === "google") {
    if (features.googleSignInOnly()) {
      return { ok: false, error: "Google is sign-in only on this instance (GOOGLE_SIGNIN_ONLY=true), so no mailbox or calendar can be connected" };
    }
    if (env().GOOGLE_PROVIDER !== "google" || !env().GOOGLE_CLIENT_ID || !env().GOOGLE_CLIENT_SECRET) {
      return { ok: false, error: "real Google provider not configured (GOOGLE_PROVIDER/GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET)" };
    }
    return { ok: true, url: googleAuthorizeUrl({ flow: "connect", subject: userId }) };
  }
  if (env().MICROSOFT_PROVIDER !== "microsoft" || !microsoftMailConfig()) {
    return {
      ok: false,
      error: "real Microsoft 365 provider not configured (MICROSOFT_PROVIDER/ENTRA_CLIENT_ID/ENTRA_CLIENT_SECRET/ENTRA_ALLOWED_TENANTS)",
    };
  }
  return { ok: true, url: microsoftAuthorizeUrl(userId) };
}
