import { resolve4 } from "node:dns/promises";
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

/**
 * What an Owner asks of the server, shared by the console's server actions, the job route and Admin's MCP tools, so
 * every path checks the same fields, asks the same service and writes the same activity log. How a job ends is
 * `job.ts`'s. `name` says a product's
 * name for the sentence the person reads.
 */

export type ServerOpStarted = { ok: true; job: string; doing: string } | { ok: false; error: string };

/**
 * One operation, from the form that names it and its fields (`buildOp`): checked, started as a job on the server and
 * recorded under the job's id. The job runs on the server and may restart Admin itself, so the answer is the job's id.
 */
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
    // A mail key is asked about before it is saved (`verify-mail.ts`): a key Resend refuses or a sender on a domain
    // it has not verified stops here; when Resend cannot be asked, the save goes ahead and says it was not checked.
    const mail = built.op === "email-set" ? await checkEmailSet(built.params) : null;
    if (mail?.refused) return { ok: false, error: mail.refused };
    if (mail?.note) built.doing += mail.note;
    // Captcha keys likewise (`verify-captcha.ts`): a secret the provider refuses would wall every respondent.
    const captcha = built.op === "captcha-set" ? await checkCaptchaSet(built.params) : null;
    if (captcha?.refused) return { ok: false, error: captcha.refused };
    if (captcha?.note) built.doing += captcha.note;
    const job = await controlStart(built.op, built.params);
    // The asking, under the job's id: the entry for how it ended is written when the job is first seen finished
    // (`followServerJob`).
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

/**
 * Before moving to a domain: whether the one wildcard record is in place and each product's new name points at this
 * server. Lookups only; nothing on the server changes.
 */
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

/** What could be added to this server, and whether each would fit. */
export async function listInstallable(): Promise<{ ok: true; products: Installable[] } | { ok: false; error: string }> {
  try {
    return { ok: true, products: installableView(await controlRead("installable")) };
  } catch (error) {
    if (error instanceof ControlError) return { ok: false, error: error.message };
    throw error;
  }
}
