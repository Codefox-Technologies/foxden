"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { changeMatching } from "@/lib/audience/bulk";
import { changeSubscriptions } from "@/lib/audience/consent";
import { archiveContacts, createContact, eraseContact, filterFromParams, getContact, splitTags, tagContacts, updateContact } from "@/lib/audience/contacts";
import { normalizeEmail } from "@/lib/audience/email";
import { addSuppression } from "@/lib/audience/suppressions";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addPersonToFennec } from "@/lib/fennec/add-person";
import { ADD_PERSON_COPY, ADD_PERSON_REFUSE } from "@/lib/fennec/words";
import { markFromSegment } from "@/lib/feedback/marks";

/**
 * Thin wrappers over `lib/audience/` (the functions the contact tools run), so the rules and sentences are the
 * same.
 */

type Done = { error?: string; changed?: number; unchanged?: number; note?: string | null };

const field = (form: FormData, name: string): string => String(form.get(name) ?? "");

function refresh(id?: string) {
  revalidatePath("/contacts");
  revalidatePath("/");
  if (id) revalidatePath(`/contacts/${id}`);
}

export type AddContactState = ActionState<{ id?: string; warning?: boolean }>;

type AddedToFennec = ActionState<{ url?: string }>;

export async function addToFennecAction(id: string, input: { firstName: string; lastName: string; company: string; note: string }): Promise<AddedToFennec> {
  try {
    const done = await addPersonToFennec(getDb(), await requireActionUser(), id, input);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.created ? ADD_PERSON_COPY.added : ADD_PERSON_COPY.already, url: done.url };
  } catch (err) {
    return actionError(err, "They could not be added to Customers. Try again.");
  }
}

export async function addContactAction(_prev: AddContactState, form: FormData): Promise<AddContactState> {
  try {
    const user = await requireActionUser();
    const topicId = field(form, "topic");
    // Said before anything is made: a lead needs a first name, a contact does not.
    const toFennec = field(form, "toFennec") === "true";
    if (toFennec && !field(form, "firstName").trim()) return { error: ADD_PERSON_REFUSE.firstName };
    const made = await createContact(getDb(), user, {
      email: field(form, "email"),
      firstName: field(form, "firstName"),
      lastName: field(form, "lastName"),
      company: field(form, "company"),
      tags: splitTags(field(form, "tags")),
      subscribe: topicId ? { topicId, basis: field(form, "basis") === "customer" ? "customer" : "consent", note: field(form, "note") } : null,
    }, "screen");
    if (isRefused(made)) return made;
    const lead = toFennec ? await addPersonToFennec(getDb(), user, made.id) : null;
    refresh();
    if (lead && isRefused(lead)) return { notice: ADD_PERSON_COPY.onlyHere(lead.error), id: made.id, warning: true };
    return { notice: lead ? ADD_PERSON_COPY.added : "Contact added.", id: made.id };
  } catch (err) {
    return actionError(err, "The contact could not be added. Try again.");
  }
}

export async function tagContactsAction(ids: string[], tags: string, untag: boolean): Promise<Done> {
  try {
    const done = await tagContacts(getDb(), await requireActionUser(), ids, splitTags(tags), { via: "screen", untag });
    if (isRefused(done)) return done;
    refresh(ids.length === 1 ? ids[0] : undefined);
    return { changed: done.changed };
  } catch (err) {
    return actionError(err, "The tags could not be changed. Try again.");
  }
}

export async function subscriptionAction(ids: string[], topicId: string, to: "subscribed" | "unsubscribed", basis: "consent" | "customer", note: string): Promise<Done> {
  try {
    const done = await changeSubscriptions(getDb(), await requireActionUser(), { via: "screen", contactIds: ids, topicId, to, basis, note });
    if (isRefused(done)) return done;
    // Nobody changed because each was their own to decide: said as the refusal it is.
    if (done.changed === 0 && done.note) return { error: done.note };
    refresh(ids.length === 1 ? ids[0] : undefined);
    return { changed: done.changed, unchanged: done.unchanged, note: done.note };
  } catch (err) {
    return actionError(err, "The subscriptions could not be changed. Try again.");
  }
}

/**
 * A tag or topic given to people picked from a segment built on survey answers is remembered as made from
 * answers.
 */
export async function tagPickedAction(segmentId: string, ids: string[], tags: string, untag: boolean): Promise<Done> {
  if (!untag) {
    try {
      await markFromSegment(getDb(), await requireActionUser(), segmentId, { kind: "tag", tags: splitTags(tags) });
    } catch (err) {
      return actionError(err, "The tags could not be changed. Try again.");
    }
  }
  return tagContactsAction(ids, tags, untag);
}

export async function subscribePickedAction(segmentId: string, ids: string[], topicId: string, to: "subscribed" | "unsubscribed", basis: "consent" | "customer", note: string): Promise<Done> {
  if (to === "subscribed") {
    try {
      await markFromSegment(getDb(), await requireActionUser(), segmentId, { kind: "subscribe", topicId });
    } catch (err) {
      return actionError(err, "The subscriptions could not be changed. Try again.");
    }
  }
  return subscriptionAction(ids, topicId, to, basis, note);
}

export async function archiveContactsAction(ids: string[], restore: boolean): Promise<Done> {
  try {
    const done = await archiveContacts(getDb(), await requireActionUser(), ids, { via: "screen", restore });
    if (isRefused(done)) return done;
    refresh(ids.length === 1 ? ids[0] : undefined);
    return { changed: done.changed, note: done.note };
  } catch (err) {
    return actionError(err, "The contacts could not be changed. Try again.");
  }
}

export type MatchingDone = { error?: string; state?: "done" | "running"; matched?: number; changed?: number; note?: string | null };

/** Up to a thousand there and then; more in the background. */
export async function changeMatchingAction(
  params: Record<string, string>,
  change: { kind: string; tags?: string; topicId?: string; basis?: string; note?: string },
): Promise<MatchingDone> {
  try {
    const { filter } = filterFromParams(params);
    const done = await changeMatching(getDb(), await requireActionUser(), {
      via: "screen",
      filter,
      change: { kind: change.kind, tags: change.tags === undefined ? undefined : splitTags(change.tags), topicId: change.topicId, basis: change.basis, note: change.note },
    });
    if (isRefused(done)) return done;
    refresh();
    return done.state === "done" ? { state: "done", matched: done.matched, changed: done.changed, note: done.note } : { state: "running", matched: done.matched };
  } catch (err) {
    return actionError(err, "The contacts could not be changed. Try again.");
  }
}

export type EditContactState = ActionState;

/** A removed row is a removed attribute. */
export async function editContactAction(id: string, _prev: EditContactState, form: FormData): Promise<EditContactState> {
  try {
    const user = await requireActionUser();
    const attributes: Record<string, string | null> = {};
    for (const old of form.getAll("attrWas")) attributes[String(old)] = null;
    const keys = form.getAll("attrKey").map(String);
    const values = form.getAll("attrValue").map(String);
    keys.forEach((key, i) => {
      if (key.trim()) attributes[key.trim()] = values[i] ?? "";
    });
    const done = await updateContact(getDb(), user, id, {
      email: field(form, "email"),
      firstName: field(form, "firstName"),
      lastName: field(form, "lastName"),
      company: field(form, "company"),
      ...(form.has("language") ? { language: String(form.get("language") ?? "") } : {}),
      tags: form.getAll("tags").map(String),
      attributes,
    }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: done.changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The contact could not be saved. Try again.");
  }
}

export async function doNotMailContactAction(id: string, note: string): Promise<Done> {
  try {
    const user = await requireActionUser();
    const contact = await getContact(getDb(), id);
    if (!contact) return { error: "This contact is no longer here." };
    const done = await addSuppression(getDb(), user, { email: contact.email, note });
    if (isRefused(done)) return done;
    refresh(id);
    revalidatePath("/do-not-mail");
    return { changed: done.added ? 1 : 0 };
  } catch (err) {
    return actionError(err, "The address could not be added. Try again.");
  }
}

/** The screen's own confirm: the person typed the contact's address. */
export async function eraseContactAction(id: string, typed: string): Promise<{ error?: string; kept?: string | null }> {
  try {
    const user = await requireActionUser();
    const contact = await getContact(getDb(), id);
    if (!contact) return { error: "This contact is no longer here." };
    if (normalizeEmail(typed) !== contact.normalizedEmail) return { error: "Type the contact's address exactly to erase it." };
    const done = await eraseContact(getDb(), user, id);
    if (isRefused(done)) return done;
    refresh();
    revalidatePath("/do-not-mail");
    return { kept: done.keptOnDoNotMail };
  } catch (err) {
    return actionError(err, "The contact could not be erased. Try again.");
  }
}
