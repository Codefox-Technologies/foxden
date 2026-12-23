"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@codefox/shared/http/action";
import { APP_IDS } from "@codefox/shared/contracts/events.ts";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { askForApp } from "@/modules/access-asks/service";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";
import { IdentityRefused, setIdentityName } from "@/modules/identities/service";
import { PHOTO_MAX_BYTES, ProfileRefused, followSignInName, removePhoto, savePhoto } from "@/modules/profile/service";

/** Every action acts on the signed-in person and nobody else: no identity id is in any form. */

const SAVED_NOTE = "Every connected product shows it within a minute.";

async function asPerson(fn: (identityId: string) => Promise<string>): Promise<ActionState> {
  const identity = await getCurrentIdentity();
  if (!identity) return { ok: false, error: "Your session has ended. Sign in again to change your profile." };
  // The demo has one shared person: a visitor must not rename or re-photograph them for the next one.
  if (isDemoVisitor(identity)) return { ok: false, error: DEMO_KEEPS_OFF };
  try {
    const notice = await fn(identity.identityId);
    revalidatePath("/profile");
    return { ok: true, notice };
  } catch (error) {
    if (error instanceof ProfileRefused || error instanceof IdentityRefused) return { ok: false, error: error.message };
    throw error;
  }
}

export async function askForAppAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return asPerson(async (identityId) => {
    const app = APP_IDS.find((id) => id === form.get("app"));
    const answer = app ? await askForApp(db, identityId, app) : "not_askable";
    if (answer === "asked") return "Asked. Your bell tells you when you have it.";
    throw new ProfileRefused("ask", answer === "unheard" ? "No Owner gets these requests in their bell. Write to one of them instead." : "You have this app already, or it cannot be given to you.");
  });
}

export async function saveNameAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return asPerson(async (identityId) => {
    const name = form.get("name");
    if (typeof name !== "string" || !name.trim()) throw new IdentityRefused("invalid_name", "Type the name you want to be shown by.");
    await setIdentityName(db, identityId, name, identityId);
    return `Name saved. ${SAVED_NOTE}`;
  });
}

export async function followSignInNameAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  return asPerson(async (identityId) => {
    await followSignInName(db, identityId, identityId);
    return "Your name will follow your Google or Microsoft account from your next sign-in.";
  });
}

export async function savePhotoAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return asPerson(async (identityId) => {
    const file = form.get("photo");
    if (!(file instanceof File) || file.size === 0) throw new ProfileRefused("bad_photo", "Choose an image to upload.");
    // Refused before it is read into memory; the service checks the size again, on the bytes.
    if (file.size > PHOTO_MAX_BYTES) throw new ProfileRefused("photo_too_large", "That photo is larger than 256 KB. Use a smaller image.");
    await savePhoto(db, identityId, new Uint8Array(await file.arrayBuffer()), { source: "upload", actorIdentityId: identityId });
    return `Photo saved. ${SAVED_NOTE}`;
  });
}

export async function removePhotoAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  return asPerson(async (identityId) => {
    await removePhoto(db, identityId, identityId);
    return `Photo removed. ${SAVED_NOTE}`;
  });
}
