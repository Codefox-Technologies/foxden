"use server";

import { fennecCompanyName } from "@/lib/integrations/fennec/company-name";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setSpaceLogo } from "@/lib/spaces/logo";
import { bulkState, type BulkState } from "@/lib/bulk";
import { pinSpace, pinSpaces } from "@/lib/spaces/pins";
import { eq } from "drizzle-orm";
import { pages } from "@/lib/db/schema";
import { COLLECTION_COLUMNS, defineSpaceType, deleteSpaceType, setSpaceType, spaceTypeBy, type SpaceTypeInput } from "@/lib/spaces/types";
import { setSpaceRecord } from "@/lib/spaces/link";
import { typeSavedNotice } from "@/lib/spaces/type-saved";
import { moveSpacesAndDeleteType } from "@/lib/spaces/type-delete";
import { changeSpaceSlug, setSpaceLook } from "@/lib/spaces/write";
import { archiveSpace, deleteSpace, restoreDeletedSpace, spaceHoldings, unarchiveSpace, type SpaceHoldings } from "@/lib/spaces/lifecycle";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { fillSpacesOfType } from "@/lib/templates/starting";

/**
 * The space types' screens' actions (0043): a person's pins, an admin's types and a space's type, a manager's look
 * for a space. Each asks for its person itself, and the functions it calls check the right (`requireAdmin`,
 * `requireSpaceRight`); a refusal written for a person reaches the form.
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

const flag = (form: FormData, key: string) => form.get(key) === "on";
const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

/** The type editor's form as `defineSpaceType` reads it: every field it shows, so an unticked box is false. */
function readTypeForm(form: FormData): SpaceTypeInput {
  const look = field(form, "look") as SpaceTypeInput["look"];
  const link = field(form, "link");
  const [app, recordType] = link.split(":");
  const sidebar = field(form, "sidebar");
  const cap = Number(field(form, "railCap"));
  const position = field(form, "position");
  return {
    key: field(form, "key") || undefined,
    singular: field(form, "singular"),
    plural: field(form, "plural"),
    position: position === "" ? undefined : Number(position),
    railCap: sidebar === "all" ? null : Number.isFinite(cap) ? cap : NaN,
    goLetters: flag(form, "goLetters"),
    look,
    icon: look === "icon" ? field(form, "icon") : undefined,
    emoji: look === "emoji" ? field(form, "emoji") : undefined,
    link: link ? { app: app!, recordType: recordType ?? "" } : null,
    holdsRooms: flag(form, "holdsRooms"),
    outsideSharing: flag(form, "outsideSharing"),
    forOneParty: flag(form, "forOneParty"),
    defaultVisibility: field(form, "defaultVisibility"),
    graphSlot: Number(field(form, "graphSlot") || "0"),
    columns: form.getAll("columns").map(String).filter((c) => (COLLECTION_COLUMNS as readonly string[]).includes(c)),
    agents: field(form, "agents") || undefined,
    startingTemplateId: form.has("startingTemplateId") ? field(form, "startingTemplateId") || null : undefined,
    staleAfterDays: form.has("staleAfterDays") ? Number(field(form, "staleAfterDays")) : undefined,
    instructionsTemplateId: form.has("instructionsTemplateId") ? field(form, "instructionsTemplateId") || null : undefined,
    linkMentions: field(form, "linkMentions") || undefined,
  };
}

/** Pins a space to this person's sidebar, or unpins it: a capped type's section shows its pins first. */
export async function pinSpaceAction(spaceId: string, pinned: boolean): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await pinSpace(getDb(), viewerOf(user), spaceId, pinned);
    revalidatePath("/", "layout");
    return { ok: true, notice: pinned ? "Pinned to your sidebar." : "Unpinned from your sidebar." };
  } catch (err) {
    return actionError(err, "Could not change the pin.");
  }
}

/** A collection's picked spaces pinned or unpinned at once (its bulk bar), each as `pinSpaceAction` does one. */
export async function pinSpacesAction(spaceIds: string[], pinned: boolean): Promise<BulkState> {
  try {
    const user = await requireActionUser();
    const outcome = await pinSpaces(getDb(), viewerOf(user), spaceIds, pinned);
    revalidatePath("/", "layout");
    return bulkState(outcome, "Could not change the pin.");
  } catch (err) {
    return actionError(err, "Could not change the pins.");
  }
}

/** An admin defines a space type, or changes one (`key` names it). A new one opens its own page. */
export async function defineSpaceTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let made: string | null = null;
  try {
    const user = await requireActionUser();
    const input: SpaceTypeInput = readTypeForm(form);
    const before = input.key ? await spaceTypeBy(getDb(), user.organisationId, { key: input.key }) : null;
    const { type, created } = await defineSpaceType(getDb(), viewerOf(user), input);
    revalidatePath("/", "layout");
    if (created || !before) made = type.key;
    else {
      // What changed, said back (the founder: a save that said nothing); the editor shows it beside Save and as a toast.
      const [starting] = type.startingTemplateId ? await getDb().select({ title: pages.title }).from(pages).where(eq(pages.id, type.startingTemplateId)) : [];
      const [instructions] = type.instructionsTemplateId ? await getDb().select({ title: pages.title }).from(pages).where(eq(pages.id, type.instructionsTemplateId)) : [];
      return { ok: true, notice: typeSavedNotice(before, type, starting?.title ?? null, instructions?.title ?? null) };
    }
  } catch (err) {
    return actionError(err, "Could not save the space type.");
  }
  redirect(`/settings/space-types/${made}?made=1`);
}

/**
 * An admin deletes a type: at once while it holds no space, else after moving every one of its spaces to the type
 * named in `moveTo` (`moveSpacesAndDeleteType`: a link the new type cannot hold ends, as the confirm said).
 */
export async function deleteSpaceTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const viewer = viewerOf(user);
    const key = text(form, "key");
    const moveTo = text(form, "moveTo");
    if (moveTo) await moveSpacesAndDeleteType(getDb(), viewer, key, moveTo);
    else await deleteSpaceType(getDb(), viewer, key);
    revalidatePath("/", "layout");
  } catch (err) {
    return actionError(err, "Could not delete the space type.");
  }
  redirect("/settings/space-types?deleted=1");
}

/** An admin moves a space to another of the organisation's types. */
export async function setSpaceTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const type = await setSpaceType(getDb(), viewerOf(user), text(form, "spaceId"), text(form, "type"));
    revalidatePath("/", "layout");
    return { ok: true, notice: `Saved. It is in ${type.plural} now.` };
  } catch (err) {
    return actionError(err, "Could not change the space's type.");
  }
}

/** An admin links a space to the record its type links to, or (blank) unlinks it (lib/spaces/link.ts). */
export async function setSpaceRecordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { changed, linkedRecordId } = await setSpaceRecord(getDb(), viewerOf(user), text(form, "spaceId"), text(form, "record") || null);
    revalidatePath("/", "layout");
    // The record is named, never shown by Fennec's own reference for it; one Fennec has not named yet is "its record".
    const name = changed && linkedRecordId ? await fennecCompanyName(getDb(), user.organisationId, linkedRecordId) : null;
    return { ok: true, notice: !changed ? "It was linked so already." : linkedRecordId ? `Linked to ${name ?? "its record"}.` : "It is linked to no record now." };
  } catch (err) {
    return actionError(err, "Could not link the space.");
  }
}

/**
 * A manager's look for a space: as its type, one of the house icons, one emoji, or an uploaded logo; and its hue. A
 * new logo replaces the last; choosing anything else removes an uploaded one.
 */
export async function setSpaceLookAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const viewer = viewerOf(user);
    const db = getDb();
    const spaceId = text(form, "spaceId");
    const look = text(form, "look");
    const hue = text(form, "hue");
    const file = form.get("logo");
    if (look === "logo") {
      const upload = file instanceof File && file.size > 0 ? Buffer.from(await file.arrayBuffer()) : null;
      if (upload) await setSpaceLogo(db, viewer, spaceId, upload);
      else if (text(form, "hasLogo") !== "1") throw new Error("Choose an image to upload: a PNG, JPEG or WebP.");
      await setSpaceLook(db, viewer, spaceId, { icon: null, emoji: null, hue: hue || null });
    } else {
      if (look === "emoji" && !text(form, "emoji").trim()) throw new Error("Type or paste one emoji.");
      await setSpaceLook(db, viewer, spaceId, {
        icon: look === "icon" ? text(form, "icon") : null,
        emoji: look === "emoji" ? text(form, "emoji") : null,
        hue: hue || null,
      });
      if (text(form, "hasLogo") === "1") await setSpaceLogo(db, viewer, spaceId, null);
    }
    revalidatePath("/", "layout");
    return { ok: true, notice: "Saved. The sidebar and its lists show it this way now." };
  } catch (err) {
    return actionError(err, "Could not change the space's look.");
  }
}

/**
 * Settings, Space types: an admin adds what the type's starting template has and its spaces lack (0062), by key, to each
 * of its spaces they may edit, moving and renaming nothing (`fillSpacesOfType`).
 */
export async function fillSpacesOfTypeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const done = await fillSpacesOfType(getDb(), viewerOf(user), field(form, "key"));
    if (!done.template) return { ok: true, notice: "This type starts its spaces from no template, so there is nothing to add." };
    revalidatePath("/", "layout");
    const made = done.filled.reduce((n, f) => n + f.made.length, 0);
    const into = done.filled.filter((f) => f.made.length).length;
    const refused = done.filled.filter((f) => f.refused);
    const parts = [
      made ? `Added ${made} ${made === 1 ? "page" : "pages"} from ${done.template.title} to ${into} ${into === 1 ? "space" : "spaces"}.` : `Every space you can edit has all of ${done.template.title} already.`,
      ...(refused.length ? [`${refused.map((f) => f.name).join(", ")}: ${refused[0]!.refused}`] : []),
      ...(done.skipped ? [`${done.skipped} ${done.skipped === 1 ? "space" : "spaces"} you cannot edit ${done.skipped === 1 ? "was" : "were"} left as ${done.skipped === 1 ? "it is" : "they are"}.`] : []),
    ];
    return { ok: true, notice: parts.join(" ") };
  } catch (err) {
    return actionError(err, "Could not add the starting template's pages.");
  }
}

/**
 * Archiving, restoring and deleting a space (0094, lib/spaces/lifecycle.ts). Each is pressed from a menu or a dialog,
 * not posted by a form, and each function it calls checks the right under the space's lock: its managers, by the right
 * they hold. A refusal reaches the person in its own words.
 */

/** What the space holds, for the confirm in front of archiving or deleting it. Its managers only. */
export async function spaceHoldingsAction(spaceId: string): Promise<ActionState & { holdings?: SpaceHoldings }> {
  try {
    const user = await requireActionUser();
    return { ok: true, holdings: await spaceHoldings(getDb(), viewerOf(user), spaceId) };
  } catch (err) {
    return actionError(err, "Could not read what the space holds.");
  }
}

export async function archiveSpaceAction(spaceId: string): Promise<ActionState & { slug?: string }> {
  try {
    const user = await requireActionUser();
    const { name, slug } = await archiveSpace(getDb(), viewerOf(user), spaceId);
    revalidatePath("/", "layout");
    return { ok: true, slug, notice: `${name} is archived. It is read only, and out of the sidebar.` };
  } catch (err) {
    return actionError(err, "Could not archive the space.");
  }
}

export async function unarchiveSpaceAction(spaceId: string): Promise<ActionState & { slug?: string }> {
  try {
    const user = await requireActionUser();
    const { name, slug } = await unarchiveSpace(getDb(), viewerOf(user), spaceId);
    revalidatePath("/", "layout");
    return { ok: true, slug, notice: `${name} is restored. It is back in the sidebar.` };
  } catch (err) {
    return actionError(err, "Could not restore the space.");
  }
}

/** Deletes a space. `confirmName` is its name as the person typed it, asked for when it holds anything. */
export async function deleteSpaceAction(spaceId: string, confirmName: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { name } = await deleteSpace(getDb(), viewerOf(user), spaceId, confirmName);
    revalidatePath("/", "layout");
    return { ok: true, notice: `${name} is deleted. It can be restored for ${TRASH_DAYS} days, from Deleted spaces.` };
  } catch (err) {
    return actionError(err, "Could not delete the space.");
  }
}

export async function restoreDeletedSpaceAction(spaceId: string): Promise<ActionState & { slug?: string }> {
  try {
    const user = await requireActionUser();
    const { name, slug, rooms } = await restoreDeletedSpace(getDb(), viewerOf(user), spaceId);
    revalidatePath("/", "layout");
    return { ok: true, slug, notice: `${name} is back as it was${rooms ? `, with its ${rooms === 1 ? "room" : `${rooms} rooms`} open again` : ""}.` };
  } catch (err) {
    return actionError(err, "Could not restore the space.");
  }
}

/** A space's address, its managers' to change: their words, then a random tail. The one it had still opens it, and the settings page moves to the new one. */
export async function changeSpaceSlugAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let slug: string;
  try {
    const user = await requireActionUser();
    const done = await changeSpaceSlug(getDb(), viewerOf(user), text(form, "spaceId"), text(form, "slug"));
    if (!done.changed) return { ok: true, notice: "Its address already says that." };
    slug = done.slug;
    revalidatePath("/", "layout");
  } catch (err) {
    return actionError(err, "Could not change the address.");
  }
  redirect(`/s/${slug}/settings/look?moved=1`);
}
