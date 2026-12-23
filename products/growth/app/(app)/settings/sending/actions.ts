"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { setCompanyAddress, setRefuseWithoutAddress } from "@/lib/company/address";
import { renameCompany } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { RAMP_SWITCH_WORDS } from "@/lib/delivery/arrival-words";
import { setFrequencyCap } from "@/lib/campaigns/cap";
import { setSendingLimits } from "@/lib/campaigns/limits";
import { setDailyLimit } from "@/lib/mail/allowance";
import { addDomain, checkSendingDomain, removeDomain } from "@/lib/mail/domains";
import { archiveSender, createSender, setDefaultSender, updateSender } from "@/lib/mail/senders";
import { setDomainRamp } from "@/lib/mail/ramp-switch";
import { sendTestEmail } from "@/lib/mail/test-send";
import { DOMAIN_STATUS_COPY, messages } from "@/lib/mail/words";
import { setTracking } from "@/lib/tracking/setting";

/**
 * Settings, Sending's actions, over `lib/mail/` (the sending tools' functions): each asks for its
 * person, refuses in the same words a tool does, and writes the same activity entry.
 */

export type SendingState = ActionState;

const field = (form: FormData, name: string): string | undefined => (form.has(name) ? String(form.get(name)) : undefined);

function refresh(): void {
  revalidatePath("/settings/sending", "layout");
}

export async function addDomainAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const done = await addDomain(getDb(), await requireActionUser(), { domain: field(form, "domain"), dkimSelector: field(form, "dkimSelector") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.domain} added and checked: ${DOMAIN_STATUS_COPY[done.status].label.toLowerCase()}.` };
  } catch (err) {
    return actionError(err, "The domain could not be added. Try again.");
  }
}

export async function checkDomainAction(id: string, _prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const selector = field(form, "dkimSelector");
    const done = await checkSendingDomain(getDb(), await requireActionUser(), id, selector === undefined ? {} : { dkimSelector: selector });
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.domain} checked: ${DOMAIN_STATUS_COPY[done.status].label.toLowerCase()}.` };
  } catch (err) {
    return actionError(err, "The domain could not be checked. Try again.");
  }
}

export async function removeDomainAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await removeDomain(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, "The domain could not be removed. Try again.");
  }
}

export async function createSenderAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const done = await createSender(getDb(), await requireActionUser(), {
      name: field(form, "name"),
      email: field(form, "email"),
      replyTo: field(form, "replyTo"),
      makeDefault: field(form, "makeDefault"),
    });
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.name} added${done.isDefault ? ", the default" : ""}.` };
  } catch (err) {
    return actionError(err, "The sender could not be added. Try again.");
  }
}

export async function updateSenderAction(id: string, _prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const done = await updateSender(getDb(), await requireActionUser(), id, { name: field(form, "name"), email: field(form, "email"), replyTo: field(form, "replyTo") }, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The sender could not be saved. Try again.");
  }
}

export async function setDefaultSenderAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await setDefaultSender(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, "The default could not be changed. Try again.");
  }
}

export async function archiveSenderAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await archiveSender(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, "The sender could not be archived. Try again.");
  }
}

export async function setDailyLimitAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const done = await setDailyLimit(getDb(), await requireActionUser(), field(form, "limit"), field(form, "confirmations"));
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.changed ? `From now on: ${messages(done.limit)} a day, and ${messages(done.confirmations)} for sign-up confirmations.` : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The limit could not be changed. Try again.");
  }
}

export async function setSendingLimitsAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const done = await setSendingLimits(getDb(), await requireActionUser(), {
      ratePerSecond: field(form, "rate"),
      bouncePercent: field(form, "bounce"),
      complaintPercent: field(form, "complaint"),
      softBouncesInRow: field(form, "softInRow"),
    });
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.changed ? "Saved: every send reads it at its next batch." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The pace could not be changed. Try again.");
  }
}

/** "How often one person hears from you": the frequency cap on (how many in how many days), or off. */
export async function setFrequencyCapAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    // The switch posts "on" when on; the hidden field before it posts "off", so the last value is the switch's.
    const on = form.getAll("on").map(String).at(-1) === "on";
    const done = await setFrequencyCap(getDb(), await requireActionUser(), on ? { emails: field(form, "emails"), days: field(form, "days") } : { off: true });
    if (isRefused(done)) return done;
    refresh();
    if (!done.changed) return { notice: "Nothing changed." };
    return { notice: done.cap ? `From now on: no more than ${done.cap.emails} marketing ${done.cap.emails === 1 ? "email" : "emails"} to one person in ${done.cap.days} ${done.cap.days === 1 ? "day" : "days"}.` : "The limit is off." };
  } catch (err) {
    return actionError(err, "The limit could not be changed. Try again.");
  }
}

/** A domain's slow start on or off (the `set_domain_ramp` tool's function, with its refusals). */
export async function setDomainRampAction(domainId: string, on: boolean): Promise<{ error?: string }> {
  try {
    const done = await setDomainRamp(getDb(), await requireActionUser(), domainId, on, "screen");
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, RAMP_SWITCH_WORDS.failed);
  }
}

/** One plain message from this sender to whoever pressed it, and to nobody else. */
export async function sendTestAction(senderId: string): Promise<{ error?: string }> {
  try {
    const done = await sendTestEmail(getDb(), await requireActionUser(), senderId);
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

/** Postal address: the company's, in every marketing email's footer. A manager's to change; blank clears it. While Foxden Admin holds it the form carries only the rule. */
export async function saveAddressAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    const by = await requireActionUser();
    const done = form.has("address") ? await setCompanyAddress(getDb(), by, String(form.get("address"))) : { changed: false, address: null };
    if (isRefused(done)) return done;
    // The switch posts "on" when on; the hidden field before it posts "off", so the last value is the switch's.
    const rule = await setRefuseWithoutAddress(getDb(), by, form.getAll("refuse").map(String).at(-1) === "on");
    if (isRefused(rule)) return rule;
    refresh();
    if (done.changed) return { notice: done.address ? "Saved. Every email's footer carries it from now on." : "The address is cleared." };
    return { notice: rule.changed ? (rule.on ? "Saved. Nothing is sent without the address." : "Saved. Emails go without an address, with a note in Before it goes.") : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The address could not be saved. Try again.");
  }
}

/** The company's name, on a Growth running alone. Connected, Foxden Admin holds the name and this refuses (`renameCompany`). */
export async function saveCompanyNameAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await renameCompany(getDb(), await requireActionUser(), String(form.get("name") ?? ""), "screen");
    if ("error" in done) return done;
    refresh();
    return { notice: done.changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The name could not be saved. Try again.");
  }
}

export async function setTrackingAction(_prev: SendingState, form: FormData): Promise<SendingState> {
  try {
    // The switch posts "on" when on; the hidden field before it posts "off", so the last value is the switch's.
    const on = form.getAll("on").map(String).at(-1) ?? "off";
    // Count opens posts like the switch above it; a form without it (an older page) leaves it as it is.
    const countOpens = form.getAll("countOpens").map(String).at(-1);
    const done = await setTracking(getDb(), await requireActionUser(), { on, countOpens });
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.changed ? `Saved: new emails are sent with tracking ${done.on ? "on" : "off"}.` : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Tracking could not be changed. Try again.");
  }
}
