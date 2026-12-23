"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth/page";
import { env } from "@/lib/config/env";
import { tickMine } from "@/lib/core/mywork/tick";
import { runCommand, type UiState } from "@/lib/ui/run";
import { WELCOME_COOKIE } from "@/lib/ui/welcome";
import { z } from "zod";

/**
 * A cookie naming the person who made the choice, so someone else signing in here still gets their own guide.
 * It holds nothing to protect.
 */
const attrs = () => ({ httpOnly: true, sameSite: "lax" as const, path: "/", secure: env().BASE_URL.startsWith("https") });

export async function dismissWelcomeAction(): Promise<void> {
  const actor = await requirePageActor("/");
  (await cookies()).set(WELCOME_COOKIE, actor.principal.id, { ...attrs(), maxAge: 400 * 86_400 });
  revalidatePath("/");
}

export async function showWelcomeAction(): Promise<void> {
  await requirePageActor("/");
  (await cookies()).set(WELCOME_COOKIE, "", { ...attrs(), maxAge: 0 });
  revalidatePath("/");
}

/** Answers the stage the record left, which Undo sends back. */
export async function tickWorkAction(input: unknown): Promise<UiState<string | null>> {
  const p = z.object({ recordId: z.uuid(), done: z.boolean(), back: z.string().max(63).optional() }).safeParse(input);
  if (!p.success) return { error: "That can't be ticked off." };
  return runCommand(await requirePageActor("/"), (ctx) => tickMine(ctx, p.data));
}
