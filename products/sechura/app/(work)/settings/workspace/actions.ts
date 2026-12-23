"use server";

import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import type { InPlaceResult } from "@/lib/ui/configure";
import type { UiState } from "@/lib/ui/run";
import { configureWorkspace } from "@/lib/ui/workspace-config";

/**
 * Applied at once for an admin, proposed for anyone else. Only operations about the workspace pass
 * (lib/ui/workspace-config.ts).
 */
export async function configureWorkspaceAction(input: unknown): Promise<UiState<InPlaceResult>> {
  const p = z.object({
    summary: z.string().max(300).optional(),
    operations: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
  }).strict().safeParse(input);
  if (!p.success) return { error: "That request wasn't understood." };
  return configureWorkspace(await requirePageActor(), p.data);
}
