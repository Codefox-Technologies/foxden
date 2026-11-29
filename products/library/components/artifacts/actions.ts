"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { artifactSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { blobStore } from "@/lib/files/store";
import { getPage } from "@/lib/pages/queries";
import { clearSandboxFlag, memberFrame, reportFrame } from "@/lib/artifacts/frames";
import { artifactVersion, readText } from "@/lib/artifacts/read";
import type { FrameMode } from "@/lib/db/schema";

export type FrameAnswer = { src: string; token: string; mode: FrameMode } | { error: string };

/** A frame for one version of an artifact the person reads (lib/artifacts/frames.ts). */
export async function artifactFrameAction(pageId: string, version: number): Promise<FrameAnswer> {
  try {
    const user = await requireActionUser();
    const frame = await memberFrame(getDb(), viewerOf(user), pageId, { version });
    return frame.ok ? { src: frame.src, token: frame.token, mode: frame.mode } : { error: frame.message };
  } catch (err) {
    return { error: actionError(err, "Could not show this interactive page.").error ?? "Could not show this interactive page." };
  }
}

/** A frame that tried to leave, reported by the page that tore it down: its version is flagged when the person can edit the page. */
export async function reportFrameAction(token: string): Promise<void> {
  if (await reportFrame(getDb(), token, viewerOf(await requireActionUser()))) revalidatePath("/p/[id]", "page");
}

/** An artifact version's source, for the editor; null when the person cannot read it or it is past the limit. */
export async function artifactSourceAction(pageId: string, version: number): Promise<{ html: string } | { error: string }> {
  try {
    const user = await requireActionUser();
    const viewer = viewerOf(user);
    const page = await getPage(getDb(), viewer, pageId);
    if (!page || page.kind !== "artifact") return { error: "There is no interactive page there that you can open." };
    const v = await artifactVersion(getDb(), { organisationId: viewer.organisationId, pageId }, version);
    if (!v) return { error: "This page has no such version." };
    if (v.entrySize > artifactSettings().maxBytes) return { error: "This interactive page's HTML is too large to edit here." };
    return { html: await readText(blobStore(), v.entryHash) };
  } catch (err) {
    return { error: actionError(err, "Could not read the source.").error ?? "Could not read the source." };
  }
}

/** An editor lets a version flagged for leaving its frame run its scripts again. */
export async function allowScriptsAction(pageId: string, version: number): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await clearSandboxFlag(getDb(), viewerOf(user), pageId, version);
  } catch (err) {
    return actionError(err, "Could not allow its scripts.");
  }
  revalidatePath(`/p/${pageId}`);
  return { ok: true, notice: "Its scripts run again." };
}
