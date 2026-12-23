"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { postLeftOutKinds } from "@/lib/emails/post-draft-server";
import {
  audienceSplit,
  createCampaign,
  duplicateCampaign,
  saveCampaignAsTemplate,
  sendCampaignTest,
  updateCampaign,
  type AudienceSplit,
  type StartFrom,
} from "@/lib/campaigns/campaigns";
import { cancelCampaign, pauseByPerson, resumeCampaign, unscheduleCampaign } from "@/lib/campaigns/control";
import { releaseCampaign, releaseWaiting, sendBack } from "@/lib/campaigns/release";
import { segmentOfOutcome, type RecipientOutcome } from "@/lib/campaigns/results";
import { pickWinner, setCampaignTest, setSubjectTest } from "@/lib/campaigns/subject-test";
import { getDb } from "@/lib/db/client";
import type { EmailDocument } from "@/lib/design/document";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a tool calls (lib/campaigns/), so the refusals and activity entries are the
 * same. Sending and scheduling both go through `releaseCampaign`.
 */

const where = (id: string) => `/campaigns/${id}`;

export async function createCampaignAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const raw = String(form.get("from") ?? "blank");
  const from: StartFrom = raw.startsWith("starter:")
    ? { kind: "starter", starter: raw.slice(8) }
    : raw.startsWith("template:")
      ? { kind: "template", templateId: raw.slice(9) }
      : raw.startsWith("campaign:")
        ? { kind: "campaign", campaignId: raw.slice(9) }
        : raw.startsWith("post:")
          ? { kind: "blog_post", postId: raw.slice(5) }
          : { kind: "blank" };
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  let left = "";
  try {
    const done = await createCampaign(getDb(), await requireActionUser(), { from });
    if ("error" in done) return done;
    id = done.id;
    planNote = await addToPlan(form.get("plan"), "campaign", id);
    if (from.kind === "blog_post") left = (await postLeftOutKinds(getDb(), from.postId)).join(",");
  } catch (err) {
    return actionError(err, "The email could not be started. Try again.");
  }
  revalidatePath("/campaigns");
  redirect(withPlanNote(`${where(id)}/write${left ? `?left=${encodeURIComponent(left)}` : ""}`, planNote));
}

export async function saveCampaignDesignAction(id: string, input: { document: EmailDocument; name?: string; subject?: string }): Promise<ActionState> {
  try {
    const done = await updateCampaign(getDb(), await requireActionUser(), id, { document: input.document, name: input.name, subject: input.subject });
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The email could not be saved. Try again.");
  }
}

/** Every version shares the campaign's own name and subject. */
export async function saveCampaignVersionAction(id: string, version: "b" | "c", input: { document: EmailDocument; name?: string; subject?: string }): Promise<ActionState> {
  try {
    const by = await requireActionUser();
    const done = await updateCampaign(getDb(), by, id, { version, document: input.document });
    if ("error" in done) return done;
    if (input.name !== undefined || input.subject !== undefined) {
      const named = await updateCampaign(getDb(), by, id, { name: input.name, subject: input.subject });
      if ("error" in named) return named;
    }
    revalidatePath(where(id));
    return { notice: `Saved version ${version.toUpperCase()}.` };
  } catch (err) {
    return actionError(err, "The version could not be saved. Try again.");
  }
}

/** The campaign as it stands, to the person asking. */
export async function sendCampaignTestAction(id: string, input: { document?: EmailDocument; senderId?: string; show?: string[] | "every"; asContactId?: string }): Promise<ActionState> {
  try {
    const done = await sendCampaignTest(getDb(), await requireActionUser(), id, { document: input.document, senderId: input.senderId, show: input.show, asContactId: input.asContactId });
    if ("error" in done) return done;
    return { notice: done.outcome === "captured" ? `The test went to this server's test mailbox, as ${done.to}.` : `A test is on its way to ${done.to}, from ${done.sender.email}.` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

export async function saveAudienceAction(id: string, input: { topicId: string | null; audience: "topic" | "segment"; segmentId: string | null }): Promise<ActionState & { split?: AudienceSplit }> {
  try {
    const db = getDb();
    const done = await updateCampaign(db, await requireActionUser(), id, {
      topicId: input.topicId ?? "",
      audience: input.audience,
      segmentId: input.audience === "segment" ? (input.segmentId ?? "") : "",
    });
    if ("error" in done) return done;
    const split = await audienceSplit(db, done);
    revalidatePath(where(id));
    return "error" in split ? { error: split.error } : { split };
  } catch (err) {
    return actionError(err, "The audience could not be saved. Try again.");
  }
}

export async function setCampaignSenderAction(id: string, senderId: string): Promise<ActionState> {
  try {
    const done = await updateCampaign(getDb(), await requireActionUser(), id, { senderId });
    if ("error" in done) return done;
    revalidatePath(`${where(id)}`);
    return {};
  } catch (err) {
    return actionError(err, "The sender could not be changed. Try again.");
  }
}

/** Frozen when it starts. */
export async function setCampaignPastCapAction(id: string, on: boolean): Promise<ActionState> {
  try {
    const done = await updateCampaign(getDb(), await requireActionUser(), id, { pastCap: on });
    if ("error" in done) return done;
    revalidatePath(`${where(id)}`);
    return {};
  } catch (err) {
    return actionError(err, "It could not be changed. Try again.");
  }
}

/** `at` is an instant (ISO 8601 with its offset), turned by the browser from the person's own time zone. */
export async function releaseCampaignAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const later = form.get("when") === "later";
    const at = later ? String(form.get("at") ?? "") : undefined;
    if (later && !at) return { error: "Choose the day and the time it goes." };
    // `fingerprint` is what the page showed (lib/campaigns/fingerprint.ts): bound when the page was drawn.
    const done = await releaseCampaign(getDb(), await requireActionUser(), id, { via: "screen", at, fingerprint });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The email could not be sent. Try again.");
  }
  revalidatePath("/campaigns");
  redirect(where(id));
}

/** Null once released; else the refusal to show. */
async function releaseWaitingOnce(id: string, fingerprint: string, form: FormData): Promise<ActionState | null> {
  try {
    const when = String(form.get("when") ?? "asked");
    const at = when === "later" ? String(form.get("at") ?? "") : undefined;
    if (when === "later" && !at) return { error: "Choose the day and the time it goes." };
    const done = await releaseWaiting(getDb(), await requireActionUser(), id, when === "asked" ? { fingerprint } : { at: when === "now" ? "" : at, asAsked: false, fingerprint });
    return "error" in done ? done : null;
  } catch (err) {
    return actionError(err, "The email could not be released. Try again.");
  }
}

/** An oversight control: no tool does this (mcp-parity.json, `human`). */
export async function releaseWaitingInPlaceAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const refused = await releaseWaitingOnce(id, fingerprint, form);
  if (refused) return refused;
  revalidatePath("/campaigns");
  revalidatePath(where(id));
  revalidatePath("/");
  return { notice: "Released." };
}

/** Null once sent back; else the refusal. */
async function sendBackOnce(id: string, form: FormData): Promise<ActionState | null> {
  try {
    const done = await sendBack(getDb(), await requireActionUser(), id, form.get("reason"));
    return "error" in done ? done : null;
  } catch (err) {
    return actionError(err, "The email could not be sent back. Try again.");
  }
}

/** No tool does this (`human`). */
export async function sendBackInPlaceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const refused = await sendBackOnce(id, form);
  if (refused) return refused;
  revalidatePath("/campaigns");
  revalidatePath(where(id));
  revalidatePath("/");
  return { notice: "Sent back." };
}

export async function pauseCampaignAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseByPerson(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: "Paused. Nothing more goes until it is resumed." };
  } catch (err) {
    return actionError(err, "The email could not be paused. Try again.");
  }
}

export async function resumeCampaignAction(id: string): Promise<ActionState> {
  try {
    const done = await resumeCampaign(getDb(), await requireActionUser(), id, "screen");
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: "Resumed." };
  } catch (err) {
    return actionError(err, "The email could not be resumed. Try again.");
  }
}

export async function cancelCampaignAction(id: string): Promise<ActionState> {
  try {
    const done = await cancelCampaign(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    revalidatePath(where(id));
    revalidatePath("/campaigns");
    return { notice: done.notSent ? `Cancelled. ${done.notSent} waiting ${done.notSent === 1 ? "recipient was" : "recipients were"} not sent.` : "Cancelled." };
  } catch (err) {
    return actionError(err, "The email could not be cancelled. Try again.");
  }
}

export async function unscheduleCampaignAction(id: string): Promise<ActionState> {
  try {
    const done = await unscheduleCampaign(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    revalidatePath(where(id));
    revalidatePath("/campaigns");
    revalidatePath("/");
    return { notice: "Back to draft. It will not go until you send or schedule it again." };
  } catch (err) {
    return actionError(err, "It could not go back to draft. Try again.");
  }
}

export async function duplicateCampaignAction(id: string): Promise<ActionState> {
  let copy: string;
  try {
    const done = await duplicateCampaign(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    copy = done.id;
  } catch (err) {
    return actionError(err, "The email could not be copied. Try again.");
  }
  revalidatePath("/campaigns");
  redirect(`${where(copy)}/write`);
}

export async function saveCampaignAsTemplateAction(id: string): Promise<ActionState> {
  let template: string;
  try {
    const done = await saveCampaignAsTemplate(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    template = done.id;
  } catch (err) {
    return actionError(err, "The design could not be kept as a template. Try again.");
  }
  revalidatePath("/templates");
  redirect(`/templates/${template}`);
}

export async function setCampaignTestAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const remove = form.get("remove") === "1";
    const field = (k: string) => (form.get(k) === null ? undefined : String(form.get(k)));
    const done = await setCampaignTest(
      getDb(),
      await requireActionUser(),
      id,
      remove
        ? { remove: true }
        : {
            what: field("what"),
            versions: field("versions"),
            subject: field("subject"),
            subjectC: field("subject_c"),
            senderIdB: field("sender_b"),
            senderIdC: field("sender_c"),
            sharePercent: field("share"),
            waitMinutes: field("wait"),
            pick: field("pick") ?? "auto",
          },
    );
    if ("error" in done) return done;
    revalidatePath(`${where(id)}`);
    const t = done.subjectTest;
    return { notice: t ? `Saved: ${t.versions === 3 ? "three" : "two"} versions will be tested.` : "The test is removed: everyone gets the one version." };
  } catch (err) {
    return actionError(err, "The test could not be saved. Try again.");
  }
}

export async function pickWinnerAction(id: string, fingerprint: string, variant: "a" | "b" | "c"): Promise<ActionState> {
  try {
    const done = await pickWinner(getDb(), await requireActionUser(), id, variant, "screen", new Date(), fingerprint);
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: `${done.frozen?.subjectTest?.what ? "Version" : "Subject"} ${variant.toUpperCase()} goes to the rest${done.state === "paused" ? " once it is resumed" : ""}.` };
  } catch (err) {
    return actionError(err, "The pick could not be saved. Try again.");
  }
}

export async function segmentOfOutcomeAction(id: string, outcome: RecipientOutcome): Promise<ActionState & { href?: string }> {
  try {
    const done = await segmentOfOutcome(getDb(), await requireActionUser(), id, outcome);
    if ("error" in done) return done;
    revalidatePath("/segments");
    const left = done.leftOut ? ` ${done.leftOut === 1 ? "One archived contact is" : `${done.leftOut} archived contacts are`} left out, as every segment leaves them.` : "";
    return { notice: `${done.name}: ${done.count === 1 ? "1 contact" : `${done.count} contacts`}.${left}`, href: `/segments/${done.id}` };
  } catch (err) {
    return actionError(err, "The segment could not be made. Try again.");
  }
}
