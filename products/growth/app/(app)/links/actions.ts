"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { answerLinkAsk, createShortLink, turnOffShortLink, turnOnShortLink, updateShortLink } from "@/lib/pages/links";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a tool calls (`lib/pages/links.ts`). Answering a tool's ask is a person's,
 * and no tool does it.
 */

const refresh = (id?: string) => {
  revalidatePath("/links");
  if (id) revalidatePath(`/links/${id}`);
};
const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
};

/**
 * The end is an instant the form worked out on the person's clock, or none. A password is written, never shown
 * again; blank keeps it.
 */
function moreOf(form: FormData) {
  if (!form.has("endsGiven")) return {};
  const after = field(form, "afterTo");
  return {
    endsAt: field(form, "endsAt") || null,
    ...(after === undefined ? {} : { afterEndPageId: after === "page" ? (field(form, "afterPageId") ?? "") : "", afterEndDestination: after === "address" ? (field(form, "afterDestination") ?? "") : "" }),
    password: field(form, "password") || undefined,
    ...(form.has("tagsGiven") ? { tags: (field(form, "tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean) } : {}),
  };
}

export async function createShortLinkAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  try {
    const to = field(form, "to");
    const done = await createShortLink(
      getDb(),
      await requireActionUser(),
      {
        name: field(form, "name"),
        code: field(form, "code"),
        domainId: field(form, "domainId"),
        ...moreOf(form),
        pageId: to === "page" ? field(form, "pageId") : undefined,
        destination: to === "address" ? field(form, "destination") : undefined,
        utmSource: field(form, "utmSource"),
        utmMedium: field(form, "utmMedium"),
        utmCampaign: field(form, "utmCampaign"),
      },
      "screen",
    );
    if ("error" in done) return done;
    id = done.id;
    planNote = await addToPlan(form.get("plan"), "short_link", id);
  } catch (err) {
    return actionError(err, "The link could not be made. Try again.");
  }
  refresh(id);
  redirect(withPlanNote(`/links/${id}`, planNote));
}

export async function updateShortLinkAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const where = form.has("to") ? (field(form, "to") === "page" ? { pageId: field(form, "pageId") ?? "", destination: "" } : { pageId: "", destination: field(form, "destination") ?? "" }) : {};
    const done = await updateShortLink(getDb(), await requireActionUser(), id, {
      name: field(form, "name"),
      ...where,
      ...(form.has("code") ? { code: field(form, "code"), domainId: field(form, "domainId"), utmSource: field(form, "utmSource"), utmMedium: field(form, "utmMedium"), utmCampaign: field(form, "utmCampaign") } : {}),
      ...moreOf(form),
    });
    if ("error" in done) return done;
    refresh(id);
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The link could not be saved. Try again.");
  }
}

/** Carries what the page drew: a link changed since is refused. */
export async function turnOnShortLinkAction(id: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await turnOnShortLink(getDb(), await requireActionUser(), id, "screen", undefined, { fingerprint });
    if ("error" in done) return done;
    refresh(id);
    return { notice: `${done.name} is live.` };
  } catch (err) {
    return actionError(err, "The link could not be turned on. Try again.");
  }
}

export async function turnOffShortLinkAction(id: string): Promise<ActionState> {
  try {
    const done = await turnOffShortLink(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh(id);
    return { notice: `${done.name} is off.` };
  } catch (err) {
    return actionError(err, "The link could not be turned off. Try again.");
  }
}

/** Turning it on carries what the page drew, bound when it was drawn. */
export async function answerLinkAskAction(id: string, turnOn: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await answerLinkAsk(getDb(), await requireActionUser(), id, turnOn ? { turnOn: true, fingerprint } : { sendBack: field(form, "reason") });
    if ("error" in done) return done;
    refresh(id);
    return { notice: turnOn ? `${done.name} is live.` : "Sent back." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

/** Refused while the link is live: it would open the link to anyone. */
export async function removeLinkPasswordAction(id: string): Promise<ActionState> {
  try {
    const done = await updateShortLink(getDb(), await requireActionUser(), id, { removePassword: true });
    if ("error" in done) return done;
    refresh(id);
    return { notice: "Password taken away." };
  } catch (err) {
    return actionError(err, "The password could not be taken away. Try again.");
  }
}
