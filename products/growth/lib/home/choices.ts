import { ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { canManage } from "@/lib/auth/require";
import { eq } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";

export const FIRST_QUESTION = "What do you want to set up first?";
export const CHOICE_HINT = "Pick one or more for your company.";

export const CHOICE_MANAGER = `Ask a ${ROLE_COPY.admin.chip.toLowerCase()} to choose the company’s first steps.`;

export const CHOICES = [
  { id: "email", label: "Send email", hint: "Emails and senders." },
  { id: "posts", label: "Post to social networks", hint: "Use a posting service’s API key or connect directly." },
  { id: "outreach", label: "Run outreach", hint: "Mailboxes and sequences." },
  { id: "ads", label: "Advertise", hint: "Ad accounts and audiences." },
  { id: "web", label: "Publish pages and forms", hint: "Pages, sign-ups and tracking." },
  { id: "listening", label: "Listen", hint: "Mentions of a name or topic." },
] as const;

export type TrackId = (typeof CHOICES)[number]["id"];

export function canChoose(by: User) {
  return by.kind === "person" && canManage(by);
}

export async function chooseTracks(db: Db, by: User, input: unknown): Promise<{ error: string } | { tracks: TrackId[] }> {
  if (!canChoose(by)) return { error: CHOICE_MANAGER };
  const invalid = { error: "Choose one or more things to do first." };
  if (!Array.isArray(input)) return invalid;
  const tracks = CHOICES.map((c) => c.id).filter((id) => input.includes(id));
  if (!tracks.length || tracks.length !== input.length) return invalid;
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ tracks: instanceSettings.startTracks }).from(instanceSettings).where(eq(instanceSettings.id, "default")).for("update");
    if (row?.tracks.join() !== tracks.join()) {
      await tx.update(instanceSettings).set({ startTracks: tracks, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "home.tracks_changed", targetType: "company", targetId: "default" });
    }
  });
  const { recordStartProgress } = await import("./start");
  await recordStartProgress(db, by);
  return { tracks };
}
