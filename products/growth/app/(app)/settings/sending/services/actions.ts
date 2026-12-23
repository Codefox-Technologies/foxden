"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { MailServiceUse } from "@/lib/db/schema";
import { setReports } from "@/lib/delivery/reports/setup";
import { sendServiceTest } from "@/lib/delivery/test";
import { checkDomainOnService } from "@/lib/mail/domains";
import { addService, changeConnection, checkService, removeService, stopUsingService, useService, type ServiceInput } from "@/lib/delivery/services";
import { HEAD } from "@/lib/brand/head";

/**
 * Adding a service, changing its connection and choosing the main or the fallback are this screen's alone: no
 * tool carries a key, and no tool puts a service in use.
 */

const refresh = (id?: string) => {
  revalidatePath("/settings/sending");
  if (id) revalidatePath(`/settings/sending/services/${id}`);
};

const fields = (form: FormData): ServiceInput => ({
  kind: form.get("kind"),
  name: form.get("name"),
  region: form.get("region"),
  configurationSet: form.get("configurationSet"),
  accessKeyId: form.get("accessKeyId"),
  secretAccessKey: form.get("secretAccessKey"),
  serverToken: form.get("serverToken"),
  stream: form.get("stream"),
  host: form.get("host"),
  port: form.get("port"),
  security: form.get("security"),
  user: form.get("user"),
  password: form.get("password"),
  practice: form.get("practice"),
});

export async function addServiceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const done = await addService(getDb(), await requireActionUser(), fields(form));
    if (isRefused(done)) return done;
    id = done.id;
    refresh(id);
  } catch (err) {
    return actionError(err, "The service could not be added. Try again.");
  }
  redirect(`/settings/sending/services/${id}`);
}

export async function changeConnectionAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await changeConnection(getDb(), await requireActionUser(), id, fields(form));
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `Checked and saved: ${done.found.words}` };
  } catch (err) {
    return actionError(err, "The connection could not be changed. Try again.");
  }
}

export async function chooseServiceAction(id: string, use: MailServiceUse): Promise<ActionState> {
  try {
    const done = await useService(getDb(), await requireActionUser(), id, use);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: use === "main" ? `It carries ${HEAD.name}'s mail now.` : "It is the fallback now." };
  } catch (err) {
    return actionError(err, "That could not be changed. Try again.");
  }
}

export async function stopUsingServiceAction(id: string): Promise<ActionState> {
  try {
    const done = await stopUsingService(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: done.main ? `Out of use. ${done.main.name} carries the mail.` : done.why ? `Out of use. ${done.why}` : "Out of use. No service carries the mail now." };
  } catch (err) {
    return actionError(err, "It could not be taken out of use. Try again.");
  }
}

export async function checkServiceAction(id: string, _prev?: ActionState, _form?: FormData): Promise<ActionState> {
  try {
    const done = await checkService(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return done.found.ok ? { notice: done.found.words } : { error: done.found.words };
  } catch (err) {
    return actionError(err, "It could not be checked. Try again.");
  }
}

export async function testServiceAction(id: string, _prev?: ActionState, _form?: FormData): Promise<ActionState> {
  try {
    const done = await sendServiceTest(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: done.outcome === "captured" ? `A test went to ${done.to}, kept in this server's test mailbox.` : `A test went to ${done.to}.` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

export async function removeServiceAction(id: string): Promise<ActionState> {
  try {
    const done = await removeService(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.name} was removed.` };
  } catch (err) {
    return actionError(err, "It could not be removed. Try again.");
  }
}

export async function checkServiceDomainAction(serviceId: string, domainId: string, _prev?: ActionState, form?: FormData): Promise<ActionState> {
  try {
    const selector = form?.get("dkimSelector");
    const done = await checkDomainOnService(getDb(), await requireActionUser(), domainId, serviceId, selector === null || selector === undefined ? {} : { dkimSelector: selector });
    if (isRefused(done)) return done;
    refresh(serviceId);
    return { notice: `${done.domain} checked.` };
  } catch (err) {
    return actionError(err, "The domain could not be checked. Try again.");
  }
}

export async function setReportsAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState<{ secret?: string }>> {
  try {
    const done = await setReports(getDb(), await requireActionUser(), id, {
      source: form.get("source"),
      topicArn: form.get("topicArn"),
      publicKey: form.get("publicKey"),
      configurationSet: form.get("configurationSet"),
      stream: form.get("stream"),
      newCredentials: form.get("newCredentials"),
    });
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: done.changed ? "Saved: reports are read from the next one." : "Nothing changed.", ...(done.credentials ? { secret: done.credentials } : {}) };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

export async function newReportsCredentialsAction(id: string): Promise<ActionState<{ secret?: string }>> {
  try {
    const done = await setReports(getDb(), await requireActionUser(), id, { newCredentials: true, source: "postmark" });
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: "New credentials made: put the new address in Postmark now. The old one stops at once.", ...(done.credentials ? { secret: done.credentials } : {}) };
  } catch (err) {
    return actionError(err, "New credentials could not be made. Try again.");
  }
}
