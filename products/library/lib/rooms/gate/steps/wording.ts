/** The heading and introduction any step may set for its visitors (configuration, never Library's words alone). */
import { z } from "zod/v3";
import { RoomRefusal } from "@/lib/rooms/rooms";
import type { FormValues, Wording } from "./step";

export const TITLE_MAX = 120;
export const INTRO_MAX = 1000;

export const wordingShape = {
  title: z.string().min(1).max(TITLE_MAX).optional(),
  intro: z.string().min(1).max(INTRO_MAX).optional(),
};

/** Blank is unset: the kind's own heading, and no introduction. */
export function wordingFrom(raw: FormValues): Wording {
  const title = (raw.title ?? "").replace(/\s+/g, " ").trim();
  const intro = (raw.intro ?? "").trim();
  if (title.length > TITLE_MAX) throw new RoomRefusal(`A step's heading is at most ${TITLE_MAX} characters.`);
  if (intro.length > INTRO_MAX) throw new RoomRefusal(`A step's introduction is at most ${INTRO_MAX} characters.`);
  return { ...(title ? { title } : {}), ...(intro ? { intro } : {}) };
}
