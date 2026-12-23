"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { MAX_PROJECT_TASKS, startProject, type StartedProject } from "@/lib/core/projects/start";
import { toUiError, type UiState } from "@/lib/ui/run";

const INPUT = z.object({
  once: z.string().uuid(),
  title: z.string().max(2_000),
  visibility: z.enum(["org", "private"]),
  client: z.string().max(100).nullable(),
  tasks: z.array(z.object({ title: z.string().max(2_000), who: z.string().uuid().nullable(), due: z.string().max(10).nullable() }).strict()).max(MAX_PROJECT_TASKS),
}).strict();

export async function startProjectAction(input: unknown): Promise<UiState<StartedProject>> {
  const actor = await requirePageActor("/projects/new");
  const p = INPUT.safeParse(input);
  if (!p.success) return { error: `That project couldn't be read. It takes at most ${MAX_PROJECT_TASKS} tasks.` };
  try {
    const data = await startProject(actor, p.data);
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) { return toUiError(e); }
}
