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
import { defineSpaceType, deleteSpaceType, setSpaceType, spaceTypeBy, type SpaceTypeInput } from "@/lib/spaces/types";
import { setSpaceRecord } from "@/lib/spaces/link";
import { typeSavedNotice } from "@/lib/spaces/type-saved";
import { moveSpacesAndDeleteType } from "@/lib/spaces/type-delete";
import { setSpaceLook } from "@/lib/spaces/write";
import { archiveSpace, deleteSpace, restoreDeletedSpace, spaceHoldings, unarchiveSpace, type SpaceHoldings } from "@/lib/spaces/lifecycle";
import { TRASH_DAYS } from "@/lib/pages/queries";

/** Each action asks for its person itself, and the functions it calls check the right. */

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

const flag = (form: FormData, key: string) => form.get(key) === "on";
const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

const NEW_TYPE_RAIL_CAP = 8;

/**
 * Every field the form shows is read, so an unticked box is false. What the form does not show (its place,
 * its instructions for agents) is not sent, so it is kept.
 */
function readTypeForm(form: FormData): SpaceTypeInput {
  const look = field(form, "look") as SpaceTypeInput["look"];
  const link = field(form, "link");
  const [app, recordType] = link.split(":");
  const key = field(form, "key") || undefined;
  return {
    key,
    singular: field(form, "singular"),
    plural: field(form, "plural"),
    railCap: key ? undefined : NEW_TYPE_RAIL_CAP,
    look,
    icon: look === "icon" ? field(form, "icon") : undefined,
    emoji: look === "emoji" ? field(form, "emoji") : undefined,
    link: link ? { app: app!, recordType: recordType ?? "" } : null,
    holdsRooms: flag(form, "holdsRooms"),
    outsideSharing: flag(form, "outsideSharing"),
    forOneParty: flag(form, "forOneParty"),
    defaultVisibility: field(form, "defaultVisibility"),
    agents: field(form, "agents") || undefined,
    startingTemplateId: field(form, "startingTemplateId") || null,
  };
}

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
      const [starting] = type.startingTemplateId ? await getDb().select({ title: pages.title }).from(pages).where(eq(pages.id, type.startingTemplateId)) : [];
      return { ok: true, notice: typeSavedNotice(before, type, starting?.title ?? null) };
    }
  } catch (err) {
    return actionError(err, "Could not save the space type.");
  }
  redirect(`/settings/space-types?made=${encodeURIComponent(made)}`);
}

/**
 * At once while it holds no space, else after moving its spaces to the type named in `moveTo`. A link the
 * new type cannot hold ends.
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

/** A new logo replaces the last; choosing anything else removes an uploaded one. */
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

/** Each function called checks the right under the space's lock. */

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

export async function deleteSpaceAction(spaceId: string, confirmName: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { name } = await deleteSpace(getDb(), viewerOf(user), spaceId, confirmName);
    revalidatePath("/", "layout");
    return { ok: true, notice: `${name} is deleted. It can be restored for ${TRASH_DAYS} days, from Trash.` };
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
