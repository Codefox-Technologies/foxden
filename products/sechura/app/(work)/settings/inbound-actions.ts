"use server";

import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth/page";
import {
  createInboundEndpoint, revealDestinationSecret, rotateInboundSecret, rotateOutboundSecret, setEndpointEnabled, setMailgunKey, updateMailbox,
} from "@/lib/cfg/secrets";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
import { createEmailTemplate } from "@/lib/inbound/endpoints";
import { keyFor } from "./save";

/**
 * Endpoints, mailboxes and signing keys are credentials: never a change set, each needs an admin in the app
 * with a recent sign-in, and every reveal or rotation is audited (lib/cfg/secrets.ts). A secret comes back
 * only in the state of the action that created, rotated or revealed it, once.
 */
export interface InboundState { error?: string; notice?: string; secret?: string; secretNote?: string; reauth?: boolean; revealed?: boolean }

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function inboundAction(_: InboundState, form: FormData): Promise<InboundState> {
  const actor = await requirePageActor("/settings/webhooks");
  try {
    const kind = { create_webhook: "endpoint", create_mailbox: "endpoint", create_email_template: "email_template" } as const;
    const does = s(form, "do") as keyof typeof kind;
    const key = kind[does] ? await keyFor(actor, kind[does], s(form, "key"), s(form, "name")) : "";
    const out = await withCommandTx(async (tx): Promise<InboundState> => {
      switch (s(form, "do")) {
        case "create_webhook": {
          const r = await createInboundEndpoint(tx, actor, { kind: "webhook", key, name: s(form, "name") });
          return { notice: `Endpoint ${r.endpoint.name} created. Senders POST to ${r.endpoint.url}.`, secret: r.secret!, secretNote: "The sender signs with this secret (Standard Webhooks)." };
        }
        case "rotate_webhook": {
          const r = await rotateInboundSecret(tx, actor, s(form, "id"));
          return { notice: "The old secret stopped working.", secret: r.secret, secretNote: "Give the sender this new secret." };
        }
        case "enable": case "disable":
          await setEndpointEnabled(tx, actor, s(form, "id"), s(form, "do") === "enable");
          return { notice: s(form, "do") === "enable" ? "Enabled." : "Disabled." };
        case "reveal_destination": {
          const r = await revealDestinationSecret(tx, actor, s(form, "url"));
          return { notice: `Signing key for ${r.origin}. This reveal is recorded.`, secret: r.secret, revealed: true, secretNote: `The receiver at ${r.origin} verifies Sechura's deliveries with it.` };
        }
        case "rotate_master":
          if (form.get("confirm") !== "on") return { error: "Tick the box to confirm: every receiver needs its new key." };
          await rotateOutboundSecret(tx, actor);
          return { notice: "Every destination's signing key changed. Reveal each one again for its receiver." };
        case "create_mailbox": {
          const host = s(form, "host");
          const r = await createInboundEndpoint(tx, actor, {
            kind: "mailbox", key, name: s(form, "name"),
            ...(host ? { imap: { host, port: Number(s(form, "port") || 993), secure: form.get("secure") === "on", user: s(form, "user"), password: String(form.get("password") ?? "") } } : {}),
          });
          return { notice: `Mailbox ${r.endpoint.name} created.${r.endpoint.url ? ` Point Mailgun's route at ${r.endpoint.url}.` : ""}` };
        }
        case "update_mailbox": {
          const host = s(form, "host");
          await updateMailbox(tx, actor, s(form, "id"), {
            name: s(form, "name") || undefined,
            imap: host ? { host, port: Number(s(form, "port") || 993), secure: form.get("secure") === "on", user: s(form, "user"), password: String(form.get("password") ?? "") } : null,
          });
          return { notice: "Saved." };
        }
        case "set_mailgun_key":
          await setMailgunKey(tx, actor, String(form.get("mailgunKey") ?? ""));
          return { notice: "The Mailgun signing key is stored. It is never shown again." };
        case "clear_mailgun_key":
          await setMailgunKey(tx, actor, null);
          return { notice: "Cleared: the environment's key (if any) is used." };
        case "create_email_template": {
          const r = await createEmailTemplate(tx, actor, { key, name: s(form, "name"), subject: s(form, "subject"), body: String(form.get("body") ?? "") });
          return { notice: "Saved. An automation can send it now." };
        }
        default:
          return { error: "That can't be done here." };
      }
    });
    revalidatePath("/settings", "layout");
    return out;
  } catch (e) {
    if (!isDomainError(e)) throw e;
    if (e.code === "reauth_required") return { error: "Confirm it's you first, then try again.", reauth: true };
    return { error: e.message };
  }
}
