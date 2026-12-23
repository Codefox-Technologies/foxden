import { resolve4 } from "node:dns/promises";
import { MAILBOX_KEYS } from "@codefox/shared/contracts/config-state.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { ControlError, controlInfo, controlRead, controlStart } from "./client";
import { checkDomain, type DomainCheck } from "./dns";
import { logAsked } from "./log";
import { buildOp, OpRefused } from "./ops";
import { installableView, type Installable } from "./readers";
import { checkCaptchaSet } from "./verify-captcha";
import { checkEmailSet } from "./verify-mail";
import { checkMailboxDomain } from "./verify-mailbox";

/**
 * Shared by the console's actions, the job route and Admin's MCP tools, so every path checks the same fields
 * and writes the same activity log.
 */

export type ServerOpStarted = { ok: true; job: string; doing: string } | { ok: false; error: string };

/** The job may restart Admin itself, so the answer is the job's id. */
export async function startServerOp(
  db: DbOrTx,
  form: FormData,
  actorIdentityId: string,
  name: (id: string) => string,
): Promise<ServerOpStarted> {
  try {
    const info = await controlInfo();
    const built = buildOp(form, info.products, name);
    if (!info.ops.includes(built.op)) return { ok: false, error: "The server does not offer that yet. Update foxden on the server." };
    // A key Resend refuses or a sender on an unverified domain stops here; when Resend cannot be asked, the save
    // goes ahead and says it was not checked (`verify-mail.ts`).
    const mail = built.op === "email-set" ? await checkEmailSet(built.params) : null;
    if (mail?.refused) return { ok: false, error: mail.refused };
    if (mail?.note) built.doing += mail.note;
    // A secret the provider refuses would wall every respondent (`verify-captcha.ts`).
    const captcha = built.op === "captcha-set" ? await checkCaptchaSet(built.params) : null;
    if (captcha?.refused) return { ok: false, error: captcha.refused };
    if (captcha?.note) built.doing += captcha.note;
    // Never a domain whose mail already goes elsewhere (`verify-mailbox.ts`).
    if (built.op === "config-set" && built.params.key === MAILBOX_KEYS[0]) {
      const mailbox = await checkMailboxDomain(String(built.params.value));
      if (mailbox.refused) return { ok: false, error: mailbox.refused };
      built.params.value = mailbox.domain;
      built.doing = `Saving ${mailbox.domain}.${mailbox.note ?? ""}`;
    }
    const job = await controlStart(built.op, built.params);
    // How it ended is written when the job is first seen finished (`followServerJob`).
    await logAsked(db, job, {
      actorIdentityId,
      action: built.action,
      entityId: typeof built.logged.product === "string" ? built.logged.product : "server",
      after: built.logged,
    });
    return { ok: true, job, doing: built.doing };
  } catch (error) {
    if (error instanceof OpRefused) return { ok: false, error: error.message };
    if (error instanceof ControlError) return { ok: false, error: [error.message, ...error.hints.slice(0, 1)].join(" ") };
    throw error;
  }
}

/** Lookups only; nothing on the server changes. */
export async function checkDomainFor(domain: string): Promise<{ ok: true; check: DomainCheck } | { ok: false; error: string }> {
  const name = domain.trim().toLowerCase();
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name)) return { ok: false, error: "That does not look like a domain. Use one such as company.com." };
  try {
    const info = await controlInfo();
    const current = new URL(env().APP_ORIGIN).hostname;
    return { ok: true, check: await checkDomain(name, info.products as AppId[], current === "localhost" ? null : current, (host) => resolve4(host)) };
  } catch (error) {
    if (error instanceof ControlError) return { ok: false, error: error.message };
    throw error;
  }
}

export async function listInstallable(): Promise<{ ok: true; products: Installable[] } | { ok: false; error: string }> {
  try {
    return { ok: true, products: installableView(await controlRead("installable")) };
  } catch (error) {
    if (error instanceof ControlError) return { ok: false, error: error.message };
    throw error;
  }
}
