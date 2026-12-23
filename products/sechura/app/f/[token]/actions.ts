"use server";

import { headers } from "next/headers";
import { clientIp } from "@/lib/auth/cookies";
import { z } from "zod/v3";
import { submitPublicForm } from "@/lib/ui/forms";
import type { UiState } from "@/lib/ui/run";

/**
 * No session: the token is the whole authority, and it only ever creates (lib/ui/forms.ts). The answer is ok
 * or a refusal, never anything about the record.
 */
const TOKEN = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/);

export async function submitPublicFormAction(token: string, input: unknown): Promise<UiState<{ redirectTo: string } | null>> {
  const t = TOKEN.safeParse(token);
  const p = z.object({ title: z.string().max(500), values: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.unknown()) }).safeParse(input);
  if (!t.success) return { error: "This form isn't taking responses.", code: "not_found" };
  if (!p.success) return { error: "That response wasn't understood." };
  // The client's address as the proxy in front of the app reports it (lib/auth/cookies requestMeta's rule).
  const ip = clientIp(await headers());
  return submitPublicForm(t.data, p.data, { ip });
}
