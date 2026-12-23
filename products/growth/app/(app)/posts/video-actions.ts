"use server";

import { actionError } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listVideos, openUploadsOf } from "@/lib/social/videos";
import { composerVideo, type ComposerVideo } from "./video-shape";

export async function listVideosAction(q: string): Promise<{ videos?: ComposerVideo[]; open?: Array<{ name: string; bytes: number }>; error?: string }> {
  try {
    const by = await requireActionUser();
    const db = getDb();
    const [page, open] = await Promise.all([listVideos(db, { q, limit: 60 }), openUploadsOf(db, by)]);
    return { videos: page.rows.map(composerVideo), open: open.map((o) => ({ name: o.name, bytes: o.bytes })) };
  } catch (err) {
    return actionError(err, "The videos could not be read. Try again.");
  }
}
