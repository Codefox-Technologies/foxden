"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { ReasonKind } from "@/lib/db/schema";
import { checkAddress } from "@/lib/outbound/address-check";
import { recordAgreement } from "@/lib/outbound/agreements";
import { checkUkCompany, companiesHouseEvidence } from "@/lib/outbound/companies-house";
import { ensureProspect, markProspect, setProspectFacts } from "@/lib/outbound/prospects";
import { addReason } from "@/lib/outbound/reasons";
import { ADDRESS_CHECK_WORDS, PROSPECT_COPY } from "@/lib/outbound/words";
import { eq } from "drizzle-orm";
import { contacts, prospects } from "@/lib/db/schema";

/** A person's agreement ("Said yes") is recorded here only: no tool can. */

const said = (form: FormData, name: string): string => (form.has(name) ? String(form.get(name)).trim() : "");

function refresh(): void {
  revalidatePath("/outreach", "layout");
}

/** A stop everywhere outreach writes to them. */
export async function leaveAloneAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await markProspect(getDb(), await requireActionUser(), "screen", said(form, "contact_id"), "left_alone");
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Left alone." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

export async function addReasonAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addReason(getDb(), await requireActionUser(), {
      contactId: said(form, "contact_id") || null,
      companyKey: said(form, "company_domain") || null,
      kind: (said(form, "kind") || "person") as ReasonKind,
      words: said(form, "words"),
      sourceUrl: said(form, "source_url") || null,
    });
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Reason added." };
  } catch (err) {
    return actionError(err, "The reason could not be saved. Try again.");
  }
}

export async function setFactsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const subscriber = said(form, "subscriber");
    const done = await setProspectFacts(getDb(), await requireActionUser(), "screen", said(form, "contact_id"), {
      ...(form.has("region") ? { region: said(form, "region").toUpperCase() || null } : {}),
      ...(["corporate", "individual", "unknown"].includes(subscriber) ? { subscriber: subscriber as "corporate" } : {}),
      ...(form.has("published_url") ? { publishedUrl: said(form, "published_url") || null } : {}),
    });
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

export async function checkAddressAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    await requireActionUser();
    const db = getDb();
    const contactId = said(form, "contact_id");
    const [c] = await db.select({ email: contacts.email }).from(contacts).where(eq(contacts.id, contactId));
    if (!c) return { error: PROSPECT_COPY.noProspect };
    const { id } = await ensureProspect(db, contactId, "person");
    const done = await checkAddress(db, c.email, { prospectId: id });
    refresh();
    return { notice: done.verdict === "ok" ? ADDRESS_CHECK_WORDS.ok : done.words };
  } catch (err) {
    return actionError(err, "The address could not be checked. Try again.");
  }
}

export async function saidYesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const channel = said(form, "channel") === "whatsapp" ? "whatsapp" : "outreach";
    const done = await recordAgreement(getDb(), await requireActionUser(), "screen", { contactId: said(form, "contact_id"), channel, said: said(form, "said") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Their yes is recorded, with what they said." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

export async function checkCompanyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const db = getDb();
    const found = await checkUkCompany(db, said(form, "query"));
    if (isRefused(found)) return found;
    const contactId = said(form, "contact_id");
    const { id } = await ensureProspect(db, contactId, "person");
    await db
      .update(prospects)
      .set({ subscriber: found.corporate ? "corporate" : "individual", subscriberEvidence: companiesHouseEvidence(found, user.id), updatedAt: new Date() })
      .where(eq(prospects.id, id));
    refresh();
    return { notice: `${found.name} (${found.number}) is ${found.corporate ? "a company" : "not a company"} at Companies House, ${found.status}.` };
  } catch (err) {
    return actionError(err, "Companies House could not be asked. Try again.");
  }
}

